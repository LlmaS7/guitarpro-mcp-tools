"""Ordered, copy-only structural edits for linear GPIF scores."""
from base64 import b64decode
from copy import deepcopy
from fractions import Fraction
import io
import json
import re
import zipfile
from xml.etree import ElementTree as ET

from gpif import SCORE, ordered_tracks, parse
from notation import TICKS, field, one, require, rhythm, upsert
from structure_views import update_views


def meter(master):
    text = master.findtext('Time', '')
    require(re.fullmatch(r'[0-9]{1,2}/[0-9]{1,3}', text), 'Unsupported meter '+text)
    n, d = map(int, text.split('/'))
    require(n and d in (1, 2, 4, 8, 16, 32, 64, 128, 256), 'Invalid meter '+text)
    return 3840*n//d


def xml(node):
    original = node.tail
    node.tail = None
    try:
        return ET.tostring(node, encoding='utf-8')
    finally:
        node.tail = original


def refs(master):
    return one(master, 'Bars').text.split()


def width(track):
    count = len(track.findall('Staves/Staff'))
    require(1 <= count <= 2, 'Expected one or two staves per track')
    return count


def mapping(old, new):
    positions = {item: i+1 for i, item in enumerate(new)}
    return [positions.get(item) for item in old]


def anchors(root, count):
    padding = int(root.findtext('BackingTrack/FramePadding', '0'))
    result = []
    for a in root.findall("MasterTrack/Automations/Automation[Type='SyncPoint']"):
        val = one(a, 'Value')
        bar = int(a.findtext('Bar'))
        pos = float(a.findtext('Position', '0'))
        require(0 <= pos <= 1 and 0 <= bar < count and
                int(val.findtext('BarOccurrence', '0')) == 0 and
                int(val.findtext('BarIndex', str(bar))) == bar, 'Nonlinear sync point at bar '+str(bar+1))
        offset = int(val.findtext('FrameOffset')) - padding
        result.append(dict(bar=bar+1, position=pos, timeMs=round(offset*1000/44100, 6)))
    return result


def rebuild_sync(root, masters, tempos):
    # Absolute media offsets are in 44.1 kHz units, even for a 16 kHz asset.
    # The original FramePadding (including negative first-beat offsets) stays.
    autos = one(root, 'MasterTrack/Automations')
    for old in autos.findall("Automation[Type='SyncPoint']"):
        autos.remove(old)
    frame = Fraction()
    for index, master in enumerate(masters):
        require(frame < 2**31, 'Sync point exceeds the GP8 frame range')
        if index in tempos:
            bpm = tempos[index]
        node = ET.SubElement(autos, 'Automation')
        for k, v in [('Type', 'SyncPoint'), ('Linear', 'false'), ('Bar', index),
                     ('Position', 0), ('Visible', 'true')]:
            field(node, k, v)
        value = ET.SubElement(node, 'Value')
        for k, v in [('BarIndex', index), ('BarOccurrence', 0), ('ModifiedTempo', bpm),
                     ('OriginalTempo', tempos[0]), ('FrameOffset', round(frame))]:
            field(value, k, v)
        frame += Fraction(meter(master)*44100*60, 960*bpm)


class Structure:
    def __init__(self, members, options):
        self.members = members
        self.options = options
        self.data = members[SCORE]
        self.root, self.spans = parse(self.data, True, {'Track', 'Tracks', 'MasterBar', 'MasterBars',
            'Bars', 'Voices', 'Beats', 'Rhythms', 'Automations', 'ScoreViews'})
        self.master = one(self.root, 'MasterTrack')
        self.tracks = ordered_tracks(self.root)
        self.masters = self.root.findall('MasterBars/MasterBar')
        self.old_tracks, self.old_masters = self.tracks[:], self.masters[:]
        self.original = {}
        for node in [*self.root.findall('.//Automations'), *self.root.findall('ScoreViews'),
                     *self.root.findall('MasterBars/MasterBar/Bars'), one(self.master, 'Tracks')]:
            self.original[node] = xml(node)
        self.tables, self.next_id, self.appended = {}, {}, {}
        for key in ('Bar', 'Voice', 'Beat', 'Rhythm', 'Note', 'Track'):
            rows = self.root.findall(key+'s/'+key)
            table = {row.get('id'): row for row in rows}
            require(len(table) == len(rows) and all(k and k.isdecimal() for k in table),
                    'Expected unique numeric '+key+' IDs')
            self.tables[key] = table
            self.next_id[key] = max(map(int, table), default=-1)+1
            self.appended[key] = []
        self.rhythms = {}
        self.losses, self.automation_log, self.steps = [], [], []
        self.impact = {}
        self.needs_approval = False
        self.max_cells = 16384
        self.warnings = []

    def add(self, key, node=None):
        number = str(self.next_id[key])
        self.next_id[key] += 1
        if node is None:
            node = ET.Element(key)
        node.set('id', number)
        self.tables[key][number] = node
        self.appended[key].append(node)
        return node

    def blank(self, master, template, clef=None):
        require(len(self.appended['Bar']) < self.max_cells, 'Too many new staff bars')
        cell, voice = self.add('Bar'), self.add('Voice')
        if template is not None:
            for tag in ('Clef', 'Ottavia'):
                if template.find(tag) is not None:
                    cell.append(deepcopy(template.find(tag)))
        if cell.find('Clef') is None:
            field(cell, 'Clef', clef or 'G2')
        field(cell, 'Voices', voice.get('id'))
        remaining, beats = meter(master), []
        while remaining:
            # Use a single dotted rest when possible. Split odd meters into
            # exact representable values; never pad them to a whole note.
            ticks = next((v for v in TICKS.values() if v <= remaining), None)
            require(ticks, 'Unrepresentable rest length')
            for dots in (3, 2, 1):
                d = ticks*(2 - Fraction(1, 2**dots))
                if d == remaining:
                    ticks = remaining
                    break
            if ticks not in self.rhythms:
                self.rhythms[ticks] = self.add('Rhythm', rhythm({'ticks': ticks})).get('id')
            beat = self.add('Beat')
            field(beat, 'Dynamic', 'F')
            ET.SubElement(beat, 'Rhythm', ref=self.rhythms[ticks])
            ET.SubElement(beat, 'Properties')
            ET.SubElement(beat, 'XProperties')
            beats.append(beat.get('id'))
            remaining -= ticks
        field(voice, 'Beats', ' '.join(beats))
        return cell.get('id')

    def beats(self, cell):
        for key in cell.findtext('Voices', '').split():
            if key == '-1':
                continue
            voice = self.tables['Voice'][key]
            yield [self.tables['Beat'][k] for k in voice.findtext('Beats', '').split()]

    def edge(self, index):
        if not 0 < index < len(self.masters):
            return
        for i, pos in ((index-1, -1), (index, 0)):
            for col, key in enumerate(refs(self.masters[i]), 1):
                for beats in self.beats(self.tables['Bar'][key]):
                    if not beats:
                        continue
                    beat = beats[pos]
                    nodes = [beat]+[self.tables['Note'][k] for k in beat.findtext('Notes', '').split()]
                    for node in nodes:
                        for item in node.iter():
                            name = item.get('name') if item.tag == 'Property' else item.tag
                            if name in ('Tie', 'Legato', 'Slur', 'Slide', 'HopoOrigin', 'HopoDestination',
                                        'LetRing', 'GraceNotes'):
                                raise ValueError(f'{name} at bar {i+1}, staff column {col}, check boundary {index}/{index+1}')

    def content_loss(self, index, masters, start, stop, **scope):
        notes = texts = sections = chords = 0
        for master in masters:
            if stop is None:
                sections += len(master.findall('Section'))
            for key in refs(master)[start:stop]:
                for beats in self.beats(self.tables['Bar'][key]):
                    for beat in beats:
                        notes += len(beat.findtext('Notes', '').split())
                        texts += int(bool(beat.findtext('FreeText') or beat.find('Lyrics/*') is not None))
                        chords += len(beat.findall('Chord'))
        self.losses.append(dict(operation=index, notes=notes, texts=texts, sections=sections, chords=chords, **scope))
        if notes or texts or sections or chords:
            self.needs_approval = True
            require(self.options['dryRun'] or self.options['allowContentLoss'],
                    f'Deleting {notes} notes, {texts} text items, {sections} sections and {chords} chords requires allowContentLoss=true')

    def linear(self):
        require(self.master.find('Anacrusis') is None, 'Pickup at bar 1 is unsupported')
        require(self.root.find('AudioTracks/*') is None, 'Separate audio tracks are unsupported')
        lanes = {a for t in [self.master, *self.tracks] for a in t.findall('Automations/Automation')}
        lanes.update(self.root.findall('Tracks/Track/RSE/ChannelStrip/Automations/Automation'))
        require(set(self.root.iter('Automation')) == lanes, 'Unsupported nested automation lane')
        columns = sum(map(width, self.tracks))
        for i, master in enumerate(self.masters, 1):
            for tag in ('Repeat', 'AlternateEndings', 'Directions', 'FreeTime', 'Fermatas', 'Anacrusis'):
                require(master.find(tag) is None, f'{tag} at bar {i} requires nonlinear playback')
            require(len(refs(master)) == columns, f'Inconsistent columns at bar {i}')
            for key in refs(master):
                require(self.tables['Bar'][key].find('SimileMark') is None, f'Simile at bar {i}')

    def lanes(self):
        for i, track in enumerate([self.master, *self.tracks]):
            groups = track.findall('Automations')
            strips = track.findall('RSE/ChannelStrip/Automations') if i else []
            require(len(groups) <= 1 and len(strips) <= 1, 'Ambiguous automation lane')
            seen = set()
            for group, auto in [(g, a) for g in groups+strips for a in g]:
                kind = auto.findtext('Type')
                if i == 0 and kind == 'SyncPoint':
                    continue
                # GP8 also writes mixer pan and volume as zero-based strip
                # parameters 11 and 12. Preserve their lane and their values.
                allowed = ('DSPParam_11', 'DSPParam_12') if group in strips else (
                    ('Tempo',) if i == 0 else ('Sound', 'Pan', 'Balance', 'Volume'))
                require(auto.tag == 'Automation' and kind in allowed, 'Unknown automation '+str(kind))
                bar = int(one(auto, 'Bar').text)
                pos = float(auto.findtext('Position', '0'))
                require(0 <= bar < len(self.masters) and 0 <= pos <= 1 and
                        auto.findtext('Linear', 'false').lower() == 'false' and (i or pos == 0),
                        f'Unsupported ramp or automation position at bar {bar+1}')
                identity = (kind, bar, pos)
                require(identity not in seen, f'Ambiguous {kind} at bar {bar+1}')
                seen.add(identity)
                yield group, auto, i, kind, bar, pos

    def tempos(self):
        result = {}
        for _, item, _, kind, bar, _ in self.lanes():
            if kind == 'Tempo':
                fields = item.findtext('Value', '').split()
                require(fields and fields[1:] in ([], ['2']) and 1 <= int(fields[0]) <= 1000,
                        f'Unsupported tempo unit at bar {bar+1}')
                result[bar] = int(fields[0])
        require(0 in result, 'Expected an initial bar-1 tempo')
        return result

    def shift(self, index, start, count, insert):
        # Keep initial settings at zero. On a cut, carry the last state of
        # each affected lane to the next surviving downbeat unless overridden.
        lanes = list(self.lanes())
        carry = {}
        if not insert and start+count < len(self.masters):
            for _, auto, track, kind, bar, pos in sorted(lanes, key=lambda e: e[4:]):
                if start <= bar < start+count:
                    carry[track, kind] = auto
                elif bar == start+count and pos == 0:
                    carry.pop((track, kind), None)
        for group, auto, track, kind, bar, pos in lanes:
            if bar < start:
                continue
            target = bar
            if insert:
                if bar or pos:
                    target = bar+count
            elif bar >= start+count:
                target = bar-count
            elif carry.get((track, kind)) is auto:
                target = start
                field(auto, 'Position', 0)
            else:
                target = None
                group.remove(auto)
            if target != bar or target is not None and float(auto.findtext('Position', '0')) != pos:
                self.automation_log.append(dict(operation=index, track=track or None, type=kind,
                    fromBar=bar+1, toBar=target+1 if target is not None else None, position=pos))
            if target is not None and target != bar:
                field(auto, 'Bar', target)

    def resize(self, index, op):
        start, count = op['bar']-1, op['count']
        insert = op['op'] == 'insertBars'
        size = len(self.masters)
        if insert:
            require(0 <= start <= size and size+count <= 10000, f'Invalid insertion bar {start+1}')
        else:
            require(0 <= start and start+count <= size and count < size,
                    f'Invalid deletion at bar {start+1}, keep at least one bar')
        self.edge(start)
        if not insert:
            self.edge(start+count)
            self.content_loss(index, self.masters[start:start+count], 0, None,
                              fromBar=start+1, throughBar=start+count)
        self.shift(index, start, count, insert)
        if insert:
            previous = self.masters[max(0, start-1)]
            new = []
            for _ in range(count):
                row = ET.Element('MasterBar')
                for tag in ('Key', 'Time', 'TripletFeel'):
                    if previous.find(tag) is not None:
                        row.append(deepcopy(previous.find(tag)))
                field(row, 'Bars', ' '.join(self.blank(row, self.tables['Bar'][k]) for k in refs(previous)))
                new.append(row)
            self.masters[start:start] = new
        else:
            del self.masters[start:start+count]

    def tempo(self, index, op):
        pos = op['bar']-1
        require(0 <= pos < len(self.masters), f'Invalid tempo bar {pos+1}')
        old = self.tempos().get(pos)
        group = one(self.master, 'Automations')
        items = [n for n in group if n.findtext('Type') == 'Tempo' and int(n.findtext('Bar')) == pos]
        if items:
            node = items[0]
        else:
            node = ET.Element('Automation')
            for k, v in [('Type', 'Tempo'), ('Linear', 'false'), ('Bar', pos), ('Position', 0), ('Visible', 'true')]:
                field(node, k, v)
            where = next((i for i, n in enumerate(group) if n.findtext('Type') != 'Tempo'
                          or int(n.findtext('Bar')) > pos), len(group))
            group.insert(where, node)
        field(node, 'Value', str(op['bpm'])+' 2')
        self.automation_log.append(dict(operation=index, type='Tempo', bar=pos+1, before=old, bpm=op['bpm']))

    def track(self, index, op):
        require(self.old_tracks == self.root.findall('Tracks/Track'), 'Custom track order cannot be changed safely')
        n = len(self.tracks)
        if op['op'] == 'deleteTrack':
            target = op['track']-1
            require(0 <= target < n and n > 1, f'Invalid track {target+1}, keep at least one track')
            track = self.tracks[target]
            begin = sum(map(width, self.tracks[:target]))
            end = begin+width(track)
            self.content_loss(index, self.masters, begin, end, track=target+1, name=track.findtext('Name'),
                              automations=len(track.findall('.//Automations/Automation')))
            update_views(self.root, self.members, n, target)
            self.tracks.pop(target)
            for row in self.masters:
                columns = refs(row)
                del columns[begin:end]
                field(row, 'Bars', ' '.join(columns))
        else:
            require(n < 128, 'Too many tracks')
            if 'error' in op:
                raise ValueError(op['error'])
            preset = self.options['instruments'][op['instrument']]
            # Generated at request time from a one-bar rest with our existing
            # alphaTab exporter. Never fetch or resolve a template by path.
            with zipfile.ZipFile(io.BytesIO(b64decode(preset['silent']))) as template:
                track = self.add('Track', ET.fromstring(template.read(SCORE)).find('Tracks/Track'))
            name = op.get('name') or preset['name']
            upsert(track, 'Name').text = name
            upsert(track, 'ShortName').text = name[:8]
            require(width(track) == 1, 'New track must have one staff')
            port = self.tracks[0].findtext('MidiConnection/Port')
            require(port in ('0','1'), 'No known MIDI port to reuse')
            used = set()
            for other in self.tracks:
                midi = one(other, 'MidiConnection')
                if midi.findtext('Port') == port:
                    require(midi.findtext('ForeOneChannelPerString', 'false') != 'true',
                            'Per-string MIDI allocation cannot be changed safely')
                    used.update(int(one(midi, k).text) for k in ('PrimaryChannel', 'SecondaryChannel'))
            drum = preset['kind'] == 'percussion'
            free = ([9, 9] if 9 not in used else []) if drum else [c for c in range(16) if c != 9 and c not in used]
            require(len(free) >= 2, 'No unused MIDI channels on the current device')
            midi = one(track, 'MidiConnection')
            for k, v in [('Port', port), ('PrimaryChannel', free[0]), ('SecondaryChannel', free[1])]:
                field(midi, k, v)
            sound = one(track, 'Sounds/Sound')
            initial = 'Track_'+track.get('id')+'_Initial'
            field(sound, 'Name', initial)
            field(sound, 'Label', initial)
            field(one(track, 'Automations/Automation'), 'Value',
                  ';'.join(sound.findtext(k) for k in ('Path', 'Name', 'Role')))
            update_views(self.root, self.members, n, n, track, 3 if preset['kind'] == 'strings' else 1)
            self.tracks.append(track)
            for row in self.masters:
                field(row, 'Bars', ' '.join([*refs(row), self.blank(row, None, preset['clef'])]))
        field(self.master, 'Tracks', ' '.join(t.get('id') for t in self.tracks))

    def audio_policy(self, op):
        policy = self.options['referencePolicy']
        order = op['op'] in ('insertBars', 'deleteBars')
        backing = self.root.findall('BackingTrack')
        marked = self.master.find("Automations/Automation[Type='SyncPoint']") is not None
        if not (backing or marked or self.options['external']):
            return
        require(len(backing) == 1 or not backing and not marked, 'Missing or ambiguous native audio track')
        require(policy != 'reject', f"Timing change at bar {op['bar']} affects recording anchors. Select referencePolicy.")
        require(not order or policy != 'preserve', 'Cannot keep anchor indices after inserting or deleting bars')
        require(not backing or policy != 'detach', 'Native backing track requires rebuild. Detach applies to external WAV only.')
        self.impact['fromBar'] = min(self.impact.get('fromBar', op['bar']), op['bar'])
        if backing and 'native' not in self.impact:
            old = anchors(self.root, len(self.old_masters))
            self.impact['native'] = dict(policy=policy, original=old)
            if policy == 'preserve':
                self.warnings.append('Original recording anchors retained. They can override score tempo during native playback.')

    def run(self):
        for i, op in enumerate(self.options['operations'], 1):
            try:
                if i == 1:
                    self.linear()
                    self.tempos()
                if op['op'] in ('insertBars', 'deleteBars', 'setTempo'):
                    self.audio_policy(op)
                    if op['op'] == 'setTempo':
                        self.tempo(i, op)
                    else:
                        self.resize(i, op)
                else:
                    self.track(i, op)
                self.steps.append(dict(operation=i, op=op['op'], bars=len(self.masters), tracks=len(self.tracks)))
            except (ValueError, TypeError, IndexError, KeyError) as exc:
                raise ValueError(f"Operation {i} ({op['op']}): {exc}") from exc
        tempos = self.tempos()
        native = self.impact.get('native')
        if native and native['policy'] == 'rebuild':
            require(len(self.masters) <= 4096, 'Too many native sync anchors')
            rebuild_sync(self.root, self.masters, tempos)
            native['estimated'] = anchors(self.root, len(self.masters))
            self.warnings.append('New sync points follow written tempo. They are estimates, not measured audio positions.')
        return dict(operations=self.steps, losses=self.losses, automations=self.automation_log, tempos=tempos,
                    referenceImpact=self.impact, warnings=self.warnings, requiresContentLossApproval=self.needs_approval,
                    mapping=dict(bars=mapping(self.old_masters, self.masters), tracks=mapping(self.old_tracks, self.tracks)))

    def encode(self):
        # Existing notes, beats, effects, credits and unknown score extensions
        # stay byte-for-byte intact. Only replace fields touched by a step.
        replacements = []

        def span(node):
            start, close = self.spans[node]
            if self.data[close-2:close] == b'/>' and self.data.index(b'>', start)+1 == close:
                return start, close
            return start, self.data.index(b'>', close)+1

        def put(node):
            if self.original[node] != xml(node):
                replacements.append((*span(node), xml(node)))

        def append_nodes(parent, payload):
            if not payload:
                return
            start, end = self.spans[parent]
            if self.data[end-2:end] == b'/>' and self.data.index(b'>', start)+1 == end:
                name = parent.tag.encode()
                require(not parent.attrib, 'Unknown attributes on '+parent.tag)
                replacements.append((start, end, b'<'+name+b'>'+payload+b'</'+name+b'>'))
            else:
                replacements.append((end, end, payload))

        def sequence(parent, old, current):
            old_set, current_set = set(old), set(current)
            for node in old:
                if node not in current_set:
                    replacements.append((*span(node), b''))
            pending = []
            for node in current:
                if node not in old_set:
                    pending.append(xml(node))
                elif pending:
                    offset = self.spans[node][0]
                    replacements.append((offset, offset, b''.join(pending)))
                    pending.clear()
            append_nodes(parent, b''.join(pending))

        if self.old_tracks != self.tracks:
            sequence(one(self.root, 'Tracks'), self.old_tracks, self.tracks)
            put(one(self.master, 'Tracks'))
            for group in self.root.findall('ScoreViews'):
                put(group)
        sequence(one(self.root, 'MasterBars'), self.old_masters, self.masters)
        for row in self.masters:
            cell = one(row, 'Bars')
            if cell in self.original:
                put(cell)
        for track in [self.master, *self.tracks]:
            for autos in track.findall('.//Automations'):
                if autos in self.original:
                    put(autos)
        for key in ('Bar', 'Beat', 'Voice', 'Rhythm'):
            if self.appended[key]:
                append_nodes(one(self.root, key+'s'), b''.join(xml(n) for n in self.appended[key]))
        parts, offset = [], 0
        for start, end, payload in sorted(replacements):
            require(start >= offset, 'Overlapping structural edits')
            parts.extend([self.data[offset:start], payload])
            offset = end
        data = b''.join([*parts, self.data[offset:]])
        require(len(data) <= 24*1024**2, 'Resulting GPIF exceeds 24 MiB')
        self.members[SCORE] = data


def edit_structure(raw, options):
    # Archive size, duplicate names and DTD are preflighted by gpif.process.
    with zipfile.ZipFile(io.BytesIO(raw)) as src:
        members = {name: src.read(name) for name in src.namelist()}
        info = {item.filename: item for item in src.infolist()}
        comment = src.comment
    editor = Structure(members, options)
    report = editor.run()
    editor.encode()
    header = json.dumps(report, separators=(',', ':'), allow_nan=False).encode()
    require(len(header) < 1024**2, 'Too many structural changes. Split the batch.')
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED) as dst:
        dst.comment = comment
        for name, data in members.items():
            dst.writestr(info.get(name, zipfile.ZipInfo(name)), data)
    return header+b'\n'+out.getvalue()
