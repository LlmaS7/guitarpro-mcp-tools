"""Copy-on-write edits on linear GPIF notation.

Original object pools stay byte-identical. Only changed paths receive new
IDs. Text replacements are applied to the original byte stream by gpif.py.
"""
from copy import deepcopy
from fractions import Fraction
from math import floor
from xml.etree import ElementTree as ET

from gpif import content_span

VALUES = ('Long', 'DoubleWhole', 'Whole', 'Half', 'Quarter', 'Eighth',
          '16th', '32nd', '64th', '128th', '256th')
TICKS = {name: 15360 >> i for i, name in enumerate(VALUES)}
NODES = {2.4: 36, 2.7: 34, 3: 31, 3.2: 31, 4: 28, 5: 24, 5.8: 34, 7: 19,
         8.2: 36, 9: 28, 9.6: 34, 12: 12, 14.7: 34, 16: 28, 17: 36, 19: 19,
         21.7: 36, 24: 24}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def one(node, name):
    items = node.findall(name)
    require(len(items) == 1, 'Missing or duplicate ' + name)
    return items[0]


def upsert(parent, tag):
    item = parent.find(tag)
    return item if item is not None else ET.SubElement(parent, tag)


def field(parent, tag, value):
    if value is None or value == 'None' or value is False:
        for old in parent.findall(tag):
            parent.remove(old)
    else:
        upsert(parent, tag).text = None if value is True else str(value)


def prop(node, name, tag, value=None):
    props = upsert(node, 'Properties')
    path = "Property[@name='%s']" % name
    for old in props.findall(path):
        props.remove(old)
    if value is not None and value is not False:
        p = ET.SubElement(props, 'Property', name=name)
        child = ET.SubElement(p, tag)
        if value is not True:
            child.text = str(value)
        return child


def get(node, name, tag, default=None):
    return node.findtext("Properties/Property[@name='%s']/%s" % (name, tag), default)


def duration(node):
    require(node.find('SecondaryTuplet') is None, 'Nested tuplets are read-only')
    value = Fraction(TICKS[one(node, 'NoteValue').text])
    dots = node.find('AugmentationDot')
    if dots is not None:
        n = int(dots.get('count', '1'))
        require(1 <= n <= 3, 'Invalid dots')
        value *= 2 - Fraction(1, 2**n)
    tuplet = node.find('PrimaryTuplet')
    if tuplet is not None:
        num, den = (int(tuplet.get(k)) for k in ('num', 'den'))
        require(1 <= num <= 256 and 1 <= den <= 256, 'Invalid tuplet')
        value *= Fraction(den, num)
    return value


def rhythm(edit):
    tag = edit.get('duration')
    dots = edit.get('dots', 0)
    if 'ticks' in edit:
        require(not any(k in edit for k in ('duration', 'dots', 'tuplet')),
                'Use ticks OR duration, dots and tuplet')
        exact = [(n, d) for d in range(4) for n, t in TICKS.items()
                 if t * (2 - Fraction(1, 2**d)) == edit['ticks']]
        require(exact, 'No exact dotted or straight value. Specify duration and tuplet')
        tag, dots = exact[0]
    require(tag in VALUES, 'Expected ticks or duration')
    node = ET.Element('Rhythm')
    if 'tuplet' in edit:
        num, den = edit['tuplet']
        ET.SubElement(node, 'PrimaryTuplet', num=str(num), den=str(den))
    if dots:
        ET.SubElement(node, 'AugmentationDot', count=str(dots))
    field(node, 'NoteValue', tag)
    return node


SLIDE_IN = {'fromBelow': 16, 'fromAbove': 32}
SLIDE_OUT = {'shift': 1, 'legato': 2, 'down': 4, 'up': 8, 'pickDown': 64, 'pickUp': 128}
ACCENTS = {'tenuto': 16, 'normal': 8, 'heavy': 4}


def named_bend(value):
    if value is None:
        return []
    start, end = value.get('startPercent', 0), value.get('endPercent', 100)
    points = [(start, value.get('from', 0))]
    if 'mid' in value:
        points.append((value.get('midPercent', (start+end)/2), value['mid']))
        if 'holdPercent' in value:
            points.append((value['holdPercent'], value['mid']))
    else:
        require('midPercent' not in value and 'holdPercent' not in value, 'Specify mid for bend midpoint or hold')
    points.append((end, value['to']))
    require(all((height*2).is_integer() if isinstance(height, float) else True for _, height in points),
            'Bend heights require half-semitone increments')
    return [(floor(offset*60/100 + 0.5), int(height*2)) for offset, height in points]


def technique(note, edit):
    for k, name in [('dead', 'Muted'), ('palmMute', 'PalmMuted'), ('tap', 'Tapped'),
                    ('leftHandTapped', 'LeftHandTapped'), ('hammer', 'HopoOrigin')]:
        if k in edit:
            prop(note, name, 'Enable', edit[k])
    if 'slide' in edit or 'slideIn' in edit or 'slideOut' in edit:
        require('slide' not in edit or not {'slideIn', 'slideOut'}.intersection(edit),
                'Use numeric slide OR named slideIn and slideOut')
        flags = edit['slide'] if 'slide' in edit else int(get(note, 'Slide', 'Flags', '0'))
        if 'slideIn' in edit:
            flags = (flags & ~48) | SLIDE_IN.get(edit['slideIn'], 0)
        if 'slideOut' in edit:
            flags = (flags & ~207) | SLIDE_OUT.get(edit['slideOut'], 0)
        require(bin(flags & 48).count('1') <= 1 and bin(flags & 207).count('1') <= 1,
                'Choose at most one slide in and one slide out')
        prop(note, 'Slide', 'Flags', flags or None)
    if 'accent' in edit or 'staccato' in edit:
        if type(edit.get('accent')) is int:
            require('staccato' not in edit, 'Use numeric accent OR named accent and staccato')
            flags = edit['accent']
        else:
            flags = int(note.findtext('Accent', '0'))
            if 'accent' in edit:
                flags = (flags & ~28) | ACCENTS.get(edit['accent'], 0)
            if 'staccato' in edit:
                flags = (flags & ~3) | int(bool(edit['staccato']))
        field(note, 'Accent', flags or None)
    if 'bend' in edit:
        bend(note, named_bend(edit['bend']))
    for k, name in [('letRing', 'LetRing'), ('vibrato', 'Vibrato'), ('left', 'LeftFingering'),
                    ('right', 'RightFingering')]:
        if k in edit:
            field(note, name, edit[k] or None)
    if 'ghost' in edit:
        field(note, 'AntiAccent', 'normal' if edit['ghost'] else None)


def bend(note, points):
    for name in ('Bended', 'BendOriginOffset', 'BendOriginValue', 'BendDestinationOffset',
                 'BendDestinationValue', 'BendMiddleOffset1', 'BendMiddleOffset2', 'BendMiddleValue'):
        prop(note, name, 'Float')
    if not points:
        return
    require(2 <= len(points) <= 4 and all(a[0] < b[0] for a, b in zip(points, points[1:])),
            'Expected increasing bend positions')
    require(len(points) != 4 or points[1][1] == points[2][1], 'GPIF holds one middle bend value')
    prop(note, 'Bended', 'Enable', True)
    for name, (offset, value) in [('Origin', points[0]), ('Destination', points[-1])]:
        prop(note, 'Bend'+name+'Offset', 'Float', offset * 100 / 60)
        prop(note, 'Bend'+name+'Value', 'Float', value * 25)
    if len(points) > 2:
        prop(note, 'BendMiddleValue', 'Float', points[1][1] * 25)
        for i, (offset, _) in enumerate(points[1:-1], 1):
            prop(note, 'BendMiddleOffset'+str(i), 'Float', offset * 100 / 60)

def set_pitch(note, staff, track, edit):
    tuning = [int(p) for p in get(staff, 'Tuning', 'Pitches', '').split()]
    ui_string = edit.get('newString', edit['string'])
    require(1 <= ui_string <= len(tuning), 'Expected a fretted staff and a valid string number')
    index = len(tuning) - ui_string
    capo = int(get(staff, 'CapoFret', 'Fret', '0'))
    require(int(get(staff, 'PartialCapoFret', 'Fret', '0')) == 0, 'Partial capo is read-only')
    base = tuning[index] + capo
    if 'midi' in edit:
        require('fret' not in edit or edit['midi'] == base + edit['fret'], 'MIDI and fret disagree')
        fret = edit['midi'] - base
    else:
        fret = edit['fret'] if 'fret' in edit else int(get(note, 'Fret', 'Fret'))
    max_fret = int(get(staff, 'FretCount', 'Fret', '36'))
    require(0 <= fret <= 36 and fret + capo <= max_fret, 'Fret outside instrument range')
    harmonic = get(note, 'HarmonicType', 'HType')
    node = float(get(note, 'HarmonicFret', 'HFret', '0'))
    if harmonic:
        require(node in NODES, 'Use a supported harmonic node, e.g. 3.2, 4, 5, 7, 9, 12, 16, 19 or 24')
    value = base + fret
    sound = (base if harmonic == 'Natural' else value) + (NODES[node] if harmonic else 0)
    require(0 <= sound <= 127, 'Sounding note outside MIDI range')
    transpose = 12 * int(track.findtext('Transpose/Octave', '0')) + int(track.findtext('Transpose/Chromatic', '0'))
    for name, pitch in [('ConcertPitch', value), ('TransposedPitch', value-transpose)]:
        dest = prop(note, name, 'Pitch', True)
        step = ('C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B')[pitch % 12]
        field(dest, 'Step', step[0])
        field(dest, 'Accidental', step[1:])
        field(dest, 'Octave', pitch // 12)
    prop(note, 'String', 'String', index)
    prop(note, 'Fret', 'Fret', fret)
    prop(note, 'Midi', 'Number', sound)


def beat_fields(beat, edit):
    for key, name in [('text', 'FreeText'), ('dynamic', 'Dynamic'), ('wah', 'Wah')]:
        if key in edit:
            field(beat, name, edit[key])
    if 'beatVibrato' in edit:
        v = edit['beatVibrato']
        prop(beat, 'VibratoWTremBar', 'Strength', v if v != 'None' else None)
    if 'pickStroke' in edit:
        v = edit['pickStroke']
        prop(beat, 'PickStroke', 'Direction', v if v != 'None' else None)
    if 'tremolo' in edit:
        field(beat, 'Tremolo', {'8': '1/2', '16': '1/4', '32': '1/8', 'None': None}[edit['tremolo']])
    if edit.get('op') == 'setBrush':
        kind = edit['type']
        direction = 'Up' if kind.endswith('Up') else 'Down'
        prop(beat, 'Brush', 'Direction', direction if kind.startswith('Brush') else None)
        field(beat, 'Arpeggio', direction if kind.startswith('Arpeggio') else None)
        props = upsert(beat, 'XProperties')
        for old in props.findall("XProperty[@id='687935489']"):
            props.remove(old)
        if kind != 'None':
            require(len(beat.findtext('Notes', '').split()) >= 2, 'Brush requires at least two strings')
            require('ticks' in edit, 'Brush duration in ticks is required')
            stroke = ET.SubElement(props, 'XProperty', id='687935489')
            field(stroke, 'Int', edit['ticks'])


def refs(node, name):
    return one(node, name).text.split()


def set_ref(node, name, pos, key):
    values = refs(node, name)
    values[pos] = key
    one(node, name).text = ' '.join(values)


class Editor:
    def __init__(self, data, spans, root, tracks):
        self.data, self.spans, self.root = data, spans, root
        self.tracks = tracks
        self.master = root.findall('MasterBars/MasterBar')
        self.pools, self.new, self.next_id = {}, {}, {}
        self.changed, self.autos, self.voices = {}, {}, {}
        for name in ('Bar', 'Voice', 'Beat', 'Note', 'Rhythm'):
            children = root.findall(name + 's/' + name)
            index = {n.get('id'): n for n in children}
            require(len(children) == len(index) and all(v and v.isdecimal() for v in index),
                    'Expected unique numeric IDs in ' + name + 's')
            self.pools[name], self.new[name] = index, []
            self.next_id[name] = 1 + max((int(k) for k in index), default=-1)

    def add(self, node):
        name = node.tag
        key = str(self.next_id[name])
        self.next_id[name] += 1
        node.set('id', key)
        node.tail = None
        self.pools[name][key] = node
        self.new[name].append(node)
        return node

    def branch(self, parent, name, pos):
        # A path is the parent instance plus the position, never the old ID.
        keys = refs(parent, name+'s')
        require(0 <= pos < len(keys) and keys[pos] in self.pools[name],
                'Missing ' + name + ' at this position')
        key = keys[pos]
        node = self.pools[name][key]
        if int(key) >= self.next_id[name] - len(self.new[name]):
            return node
        child = self.add(deepcopy(node))
        set_ref(parent, name+'s', pos, child.get('id'))
        return child

    def length(self, beat):
        if beat.find('GraceNotes') is not None:
            return Fraction()
        return duration(self.pools['Rhythm'][one(beat, 'Rhythm').get('ref')])

    def starts(self, voice):
        offsets = [Fraction()]
        for key in refs(voice, 'Beats'):
            offsets.append(offsets[-1] + self.length(self.pools['Beat'][key]))
        return offsets

    def note_index(self, beat, staff, string):
        n = len(get(staff, 'Tuning', 'Pitches', '').split())
        require(1 <= string <= n, 'String outside tuning')
        ids = beat.findtext('Notes', '').split()
        hits = [i for i, k in enumerate(ids) if get(self.pools['Note'][k], 'String', 'String') == str(n-string)]
        require(len(hits) == 1, 'No unique note at requested string')
        return hits[0]

    def replace_notes(self, beat, staff, track, notes):
        require(len({n['string'] for n in notes}) == len(notes), 'Duplicate string in chord')
        ids = []
        for spec in notes:
            node = ET.Element('Note')
            set_pitch(node, staff, track, spec)
            field(node, 'InstrumentArticulation', 0)
            technique(node, spec)
            ids.append(self.add(node).get('id'))
        field(beat, 'Notes', ' '.join(ids) or None)

    def new_beat(self, staff, track, spec, dynamic='F'):
        beat = ET.Element('Beat')
        field(beat, 'Dynamic', spec.get('dynamic', dynamic))
        ET.SubElement(beat, 'Rhythm', ref=self.add(rhythm(spec)).get('id'))
        self.replace_notes(beat, staff, track, spec['notes'])
        beat_fields(beat, spec)
        upsert(beat, 'Properties')
        upsert(beat, 'XProperties')
        return self.add(beat).get('id')

    def check_links(self, beat):
        for key in beat.findtext('Notes', '').split():
            old = self.pools['Note'][key]
            require(old.find('Tie') is None and all(old.find("Properties/Property[@name='%s']" % t) is None
                    for t in ('HopoOrigin', 'HopoDestination')), 'Replace tied or linked notes individually')

    def automation(self, edit, track):
        require(not any(k in edit for k in ('beat', 'offsetTicks')), 'Use position for automation')
        kind, value = edit['type'], edit['value']
        bar = edit['bar'] - 1
        master = kind == 'Tempo'
        if master:
            require(isinstance(value, (int, float)) and 20 <= value <= 300 and int(value) == value,
                    'Use an integer BPM from 20 to 300')
            value = str(int(value)) + ' 2'
        elif kind == 'Sound':
            sounds = {';'.join(s.findtext(key, '') for key in ('Path', 'Name', 'Role'))
                      for s in track.findall('Sounds/Sound')}
            require(value in sounds, 'Sound must reference an existing Path;Name;Role')
        else:
            require(isinstance(value, (int, float)) and 0 <= value <= 1, 'Use normalized automation 0..1')
        parent = one(self.root, 'MasterTrack') if master else track
        autos = one(parent, 'Automations')
        if autos not in self.autos:
            self.autos[autos] = deepcopy(autos)
        dest = self.autos[autos]
        pos = edit.get('position', 0)
        hits = [a for a in dest.findall('Automation') if a.findtext('Type') == kind
                and int(a.findtext('Bar')) == bar and abs(float(a.findtext('Position', '0'))-pos) < 1e-8]
        require(len(hits) <= 1, 'Ambiguous existing automation')
        if hits:
            item = hits[0]
            if master:
                require(item.findtext('Value', '').split()[1:] in ([], ['2']), 'Unexpected tempo unit')
        else:
            item = ET.Element('Automation')
            field(item, 'Type', kind)
            field(item, 'Linear', 'false')
            field(item, 'Bar', bar)
            field(item, 'Position', pos)
            field(item, 'Visible', 'true')
            i = next((i for i, a in enumerate(dest) if a.tag == 'Automation' and
                      (int(a.findtext('Bar')), float(a.findtext('Position', '0'))) > (bar, pos)), len(dest))
            dest.insert(i, item)
        if 'linear' in edit:
            field(item, 'Linear', str(edit['linear']).lower())
        field(item, 'Value', value)

    def apply(self, edit):
        op = edit['op']
        ti, bi = edit['track']-1, edit['bar']-1
        require(0 <= ti < len(self.tracks) and 0 <= bi < len(self.master), 'Track or bar outside score')
        track = self.tracks[ti]
        if op == 'setAutomation':
            self.automation(edit, track)
            return
        si, vi = edit.get('staff', 1)-1, edit.get('voice', 1)-1
        staves = [t.findall('Staves/Staff') for t in self.tracks]
        require(all(staves) and 0 <= si < len(staves[ti]), 'Missing or ambiguous staff')
        staff = staves[ti][si]
        master = self.master[bi]
        require(len(refs(master, 'Bars')) == sum(map(len, staves)), 'Inconsistent staff count')
        if master not in self.changed:
            self.changed[master] = one(master, 'Bars').text
        bar = self.branch(master, 'Bar', sum(map(len, staves[:ti])) + si)
        require(bar.find('SimileMark') is None, 'Repeated simile is read-only')
        local = self.branch(bar, 'Voice', vi)
        offsets = self.starts(local)
        self.voices.setdefault(local, offsets[-1])
        require(('beat' in edit) != ('offsetTicks' in edit), 'Supply beat OR offsetTicks')
        if 'beat' in edit:
            pos = edit['beat']-1
        else:
            matches = [i for i, tick in enumerate(offsets[:-1]) if round(tick) == edit['offsetTicks']]
            require(len(matches) == 1, 'Ambiguous or missing onset. Use the beat number')
            pos = matches[0]
        ids = refs(local, 'Beats')
        require(0 <= pos < len(ids), 'Beat outside voice')
        if op == 'replaceRange':
            stop = pos + edit['count']
            require(stop <= len(ids), 'Range outside voice')
            old = [self.pools['Beat'][k] for k in ids[pos:stop]]
            for b in old:
                self.check_links(b)
                require(b.find('GraceNotes') is None, 'Cannot replace a grace group')
            new = [self.new_beat(staff, track, spec, old[0].findtext('Dynamic', 'F')) for spec in edit['beats']]
            require(sum(self.length(self.pools['Beat'][k]) for k in new) == offsets[stop]-offsets[pos],
                    'Replacement duration must match the original range')
            one(local, 'Beats').text = ' '.join(ids[:pos] + new + ids[stop:])
            return
        beat = self.branch(local, 'Beat', pos)
        if op == 'setDuration':
            require(beat.find('GraceNotes') is None, 'Cannot retime a grace group')
            one(beat, 'Rhythm').set('ref', self.add(rhythm(edit)).get('id'))
        elif op == 'replaceBeat':
            self.check_links(beat)
            self.replace_notes(beat, staff, track, edit['notes'])
        elif op in ('setBrush', 'setDynamic', 'setText'):
            if op == 'setBrush' and edit['type'] != 'None':
                require(edit.get('ticks', 0) <= self.length(beat), 'Brush exceeds beat duration')
            beat_fields(beat, edit)
        else:
            if op == 'setTechnique':
                beat_keys = {'beatVibrato', 'wah', 'pickStroke', 'tremolo'}
                note_keys = {'palmMute', 'dead', 'letRing', 'ghost', 'hammer', 'tap', 'accent', 'staccato',
                             'leftHandTapped', 'slide', 'slideIn', 'slideOut', 'vibrato', 'bend'}
                require((note_keys | beat_keys).intersection(edit), 'Specify a technique')
                beat_fields(beat, edit)
                if not note_keys.intersection(edit):
                    return
            require('string' in edit, 'Specify the target string')
            idx = self.note_index(beat, staff, edit['string'])
            note = self.branch(beat, 'Note', idx)
            if op == 'replaceNote':
                require(any(k in edit for k in ('newString', 'fret', 'midi')), 'No note change requested')
                require(note.find('Tie') is None, 'Pitch changes on tied notes require a complete tie-chain edit')
                set_pitch(note, staff, track, edit)
                strings = [get(self.pools['Note'][k], 'String', 'String') for k in refs(beat, 'Notes')]
                require(len(strings) == len(set(strings)), 'Duplicate string in chord')
            elif op == 'setHarmonic':
                kind, node = edit['type'], edit.get('harmonicFret')
                if kind == 'None':
                    require(node is None, 'Omit harmonicFret when removing a harmonic')
                    kind = None
                else:
                    require(node in NODES, 'Use a valid harmonic node, e.g. 3.2, 4, 5, 7, 9 or 12')
                prop(note, 'HarmonicType', 'HType', kind)
                prop(note, 'HarmonicFret', 'HFret', node)
                set_pitch(note, staff, track, edit)
            elif op == 'setBend':
                bend(note, edit['points'])
            elif op in ('setFingering', 'setTechnique'):
                require(op != 'setFingering' or 'left' in edit or 'right' in edit, 'Choose a fingering')
                technique(note, edit)
            else:
                raise ValueError('Unsupported patch operation')

    def finish(self):
        changes = []
        for voice, original in self.voices.items():
            require(self.starts(voice)[-1] == original, 'Patch would change the total duration of this voice')
        for master in self.changed:
            node = one(master, 'Bars')
            start, end, _ = content_span(self.data, self.spans, node)
            changes.append((start, end, node.text.encode()))
        for name, nodes in self.new.items():
            if nodes:
                container = one(self.root, name+'s')
                pos, end = self.spans[container]
                payload = b''.join(ET.tostring(n, encoding='utf-8') for n in nodes)
                if self.data[end-2:end] == b'/>':
                    key = container.tag.encode()
                    changes.append((pos, end, b'<'+key+b'>'+payload+b'</'+key+b'>'))
                else:
                    changes.append((end, end, payload))
        for old, new in self.autos.items():
            start, end = self.spans[old]
            if self.data[end-2:end] != b'/>':
                end = self.data.index(b'>', end) + 1
            new.tail = None
            changes.append((start, end, ET.tostring(new, encoding='utf-8')))
        require(sum(len(s) for _, _, s in changes) <= 8*1024**2, 'Patch too large')
        return changes


def patch(data, spans, root, tracks, edits):
    editor = Editor(data, spans, root, tracks)
    for i, edit in enumerate(edits, 1):
        try:
            editor.apply(edit)
        except (KeyError, ValueError, IndexError, TypeError) as exc:
            raise ValueError(f"Edit {i} ({edit['op']}): {exc}") from exc
    return editor.finish()
