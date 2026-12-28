"""Conservative GPIF graph analysis. No ID reassignment, no history deletion."""
from collections import Counter
import io
import json
import zipfile
from gpif import SCORE, archive, full_span, parse

KINDS = ('Bar', 'Voice', 'Beat', 'Note', 'Rhythm')
# Restrict removal to known output of the pinned writer. Unknown extensions
# may contain additional references even when all the standard edges resolve.
KNOWN = set("""
Accidental AccidentalCount Album Articulation Articulations Artist AudioEngineState AudioTracks
AutoBrush Automation Automations Bar Bars Beat Beats Bitset ChannelStrip Chromatic Clef Color
ConcertPitchStemOrientation Copyright Dynamic Element Elements Enable Encoding EncodingDescription
FirstPageFooter FirstPageHeader Flat ForcedSound ForeOneChannelPerString Fret GPIF GPRevision GPVersion
IconId InputMidiNumbers Instructions Instrument InstrumentArticulation InstrumentSet Items Key LSB
Label LabelVisible LineCount Linear Lyrics MIDI MSB MasterBar MasterBars MasterTrack MidiConnection
Mode MultiVoice Music Name Note NoteValue Noteheads Notes Notices Number Octave OutputMidiNumber
OutputRSESound PageFooter PageHeader PalmMute Parameters Path Pitch Pitches PlaybackState PlayingStyle
Port Position PrimaryChannel Program Properties Property RSE Rhythm Rhythms Role Score ScoreSystemsDefaultLayout
ScoreSystemsLayout ScoreZoom ScoreZoomPolicy SecondaryChannel Sharps ShortName Sound SoundbankName
Sounds Staff StaffLine Staves Step String SubTitle SystemsDefautLayout SystemsLayout Tabber
TechniquePlacement TechniqueSymbol Time Title Track Tracks Transpose Type UseOneChannelPerString
Value Visible Voice Voices Words WordsAndMusic XProperties Tie LetRing Accent AntiAccent Vibrato
AugmentationDot PrimaryTuplet FreeText TransposedPitchStemOrientation HopoOrigin HopoDestination
""".split())
ATTRS = {'Track': {'id'}, 'GPRevision': {'required', 'recommended'}, 'Property': {'name'},
         'Lyrics': {'dispatched'}, 'ChannelStrip': {'version'}, 'Tie': {'origin', 'destination'},
         'PrimaryTuplet': {'num', 'den'}, 'AugmentationDot': {'count'}}
MEMBERS = {'VERSION', 'Content/', SCORE, 'Content/BinaryStylesheet', 'Content/PartConfiguration',
           'Content/LayoutConfiguration'}


def references(node):
    kind = node.tag
    if kind == 'Beat':
        for rhythm in node.findall('Rhythm'):
            yield 'Rhythm', rhythm.get('ref', '')
    target = {'MasterBar': 'Bar', 'Bar': 'Voice', 'Voice': 'Beat', 'Beat': 'Note'}.get(kind)
    if target:
        for child in node.findall(target + 's'):
            for value in (child.text or '').split():
                if value != '-1' or target != 'Voice':
                    yield target, value


def walk(start, edges):
    found, todo = set(), list(start)
    while todo:
        key = todo.pop()
        if key in found or key not in edges:
            continue
        found.add(key)
        todo.extend(edges[key])
    return found


class Graph:
    def __init__(self, source):
        self.data = data = source.read(SCORE)
        root, spans = parse(data, True, KINDS)
        self.regions, self.edges = {}, {}
        problems, unknown, duplicates = set(), set(), set()
        revision = root.find('GPRevision')
        if (root.findtext('GPVersion') != '8.1.3' or revision is None or
                revision.get('required') != '12024' or revision.get('recommended') != '13000'):
            problems.add('unsupported GPIF version')
        if root.find('BackingTrack') is not None or root.find('Assets') is not None:
            problems.add('native media or asset references')
        if set(source.namelist()) - MEMBERS:
            problems.add('unrecognized archive members')
        defs = set()
        for kind in KINDS:
            if len(root.findall(kind + 's')) != 1:
                problems.add('missing or duplicate ' + kind + 's')
            for node in root.findall(kind + 's/' + kind):
                defs.add(node)
                key = (kind, node.get('id', ''))
                if not key[1].isascii() or not key[1].isdecimal() or len(key[1]) > 10 or str(int(key[1])) != key[1]:
                    problems.add('invalid definition ID')
                if key in self.edges:
                    duplicates.add(key)
                self.edges[key] = list(references(node))
                self.regions[key] = full_span(data, spans, node)
                if kind == 'Beat' and len(node.findall('Rhythm')) != 1:
                    problems.add('ambiguous beat rhythm')
                if kind in ('Voice','Bar') and len(node.findall('Beats' if kind == 'Voice' else 'Voices')) != 1:
                    problems.add('ambiguous voice list')
        rhythm_refs = set(root.findall('Beats/Beat/Rhythm'))
        for n in root.iter():
            if len(unknown) >= 16:
                break
            if n.tag not in KNOWN:
                unknown.add(n.tag[:80])
            allowed = {'id'} if n in defs else {'ref'} if n in rhythm_refs else ATTRS.get(n.tag, ())
            for name in n.attrib:
                if name not in allowed:
                    unknown.add((n.tag+'@'+name)[:80])
            if n.tag == 'Property' and any(w in n.get('name', '').lower() for w in ('ref','noteid','beatid','barid','voiceid','rhythmid')):
                unknown.add('unrecognized property reference')
        masters = root.findall('MasterBars/MasterBar')
        if not masters or len(root.findall('MasterBars')) != 1 or any(len(n.findall('Bars')) != 1 for n in masters):
            problems.add('ambiguous master bars')
        starts = [ref for m in masters for ref in references(m)]
        self.live = walk(starts, self.edges)
        counts = Counter(starts)
        for refs in self.edges.values():
            counts.update(refs)
        dangling = counts.keys() - self.edges.keys()
        if unknown:
            problems.add('unknown XML extensions')
        if dangling:
            problems.add('dangling references')
        if duplicates:
            problems.add('duplicate IDs')
        self.problems = problems
        self.dead = self.edges.keys() - self.live
        self.report = dict(xmlBytes=len(data), types={}, unknown=sorted(unknown),
                           duplicates=sorted(duplicates)[:16], dangling=sorted(dangling)[:16])
        for kind in KINDS:
            keys = [k for k in self.edges if k[0] == kind]
            active = sum(k in self.live for k in keys)
            self.report['types'][kind] = dict(total=len(root.findall(kind+'s/'+kind)), reachable=active,
                                               orphaned=len(keys)-active, shared=sum(counts[k]>1 for k in keys))

    def body(self, key):
        lo, hi = self.regions[key]
        return self.data[lo:hi]


def compact(raw, req):
    cut = req['parentSize']
    current = archive(raw[cut:])
    after = Graph(current)
    old = Graph(archive(raw[:cut])) if cut else after
    reasons = old.problems | after.problems
    if not req.get('trusted'):
        reasons.add('requires MCP-generated native score')
    if not cut:
        reasons.add('no verified edit baseline')
    # Keep pre-existing orphan subgraphs, including formerly live descendants
    # which still have inbound references from those old orphan definitions.
    protected = walk(old.dead, after.edges)
    candidates = after.dead - protected
    if any(k in old.edges and old.body(k) != after.body(k) for k in candidates):
        reasons.add('old definition changed in place')
    if not candidates:
        reasons.add('no new unreferenced definitions')
    regions = sorted(after.regions[k] for k in candidates)
    if any(lo < prev for (_, prev), (lo, _) in zip(regions, regions[1:])):
        reasons.add('overlapping XML regions')
    result = dict(before=old.report, after=after.report, eligible=not reasons,
                  candidateBytes=sum(hi-lo for lo, hi in regions),
                  newlyUnreachable={k: sum(x[0]==k for x in candidates) for k in KINDS},
                  reasons=sorted(reasons), removed=0, inputBytes=len(raw)-cut)
    payload = b''
    if not reasons:
        cursor, parts = 0, []
        for lo, hi in regions:
            parts.append(after.data[cursor:lo])
            cursor = hi
        clean = b''.join([*parts, after.data[cursor:]])
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w') as target:
            target.comment = current.comment
            for item in current.infolist():
                target.writestr(item, clean if item.filename == SCORE else current.read(item))
        payload = out.getvalue()
        checked = Graph(archive(payload))
        if (checked.problems or checked.live != after.live or checked.dead != after.dead-candidates or
                any(checked.body(k) != after.body(k) for k in checked.edges)):
            raise ValueError('GPIF graph mismatch after pruning')
        result.update(compacted=checked.report, removed=len(candidates), outputBytes=len(payload))
    return json.dumps(result, separators=(',', ':')).encode() + b'\n' + payload
