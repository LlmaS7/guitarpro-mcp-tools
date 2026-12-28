"""Whole-voice edits use the patch editor's immutable pools and byte spans."""
from fractions import Fraction
from xml.etree import ElementTree as ET
from gpif import content_span
from notation import Editor, TICKS, field, get, one, refs, require


def enable_voices(editor):
    score = one(editor.root, 'Score')
    node = score.find('MultiVoice')
    if node is None:
        pos, end = editor.spans[score]
        require(editor.data[end-2:end] != b'/>', 'Empty score header')
        return [(end, end, b'<MultiVoice>1&gt;</MultiVoice>')]
    if (node.text or '').strip().startswith('1'):
        return []
    start, end, empty = content_span(editor.data, editor.spans, node)
    return [(start, end, b'<MultiVoice>1&gt;</MultiVoice>' if empty else b'1&gt;')]


class VoiceEditor(Editor):
    enable = False

    def write(self, part):
        ti, si, bi, vi = [part[key]-1 for key in ('track', 'staff', 'bar', 'voice')]
        require(0 <= ti < len(self.tracks) and 0 <= bi < len(self.master), 'Track or bar outside score')
        track, master = self.tracks[ti], self.master[bi]
        staves = [t.findall('Staves/Staff') for t in self.tracks]
        require(all(staves) and 0 <= si < len(staves[ti]), 'Missing or ambiguous staff')
        staff = staves[ti][si]
        require(master.find('FreeTime') is None and (bi or self.root.find('MasterTrack/Anacrusis') is None),
                'Pickup and free-time bars are read-only')
        numerator, denominator = map(int, one(master, 'Time').text.split('/'))
        require(0 < numerator <= 256 and 0 < denominator <= 256, 'Unsupported time signature')
        capacity = Fraction(3840 * numerator, denominator)
        require(len(refs(master, 'Bars')) == sum(map(len, staves)), 'Inconsistent staff count')
        self.changed.setdefault(master, one(master, 'Bars').text)
        bar = self.branch(master, 'Bar', sum(map(len, staves[:ti])) + si)
        require(bar.find('SimileMark') is None, 'Repeated simile is read-only')
        slots = refs(bar, 'Voices')
        require(0 <= vi < 4 and 1 <= len(slots) <= 4, 'Invalid voice slots')
        slots.extend(['-1'] * (vi+1-len(slots)))
        op = part['op']
        exists = slots[vi] != '-1'
        if op == 'create':
            require(not exists, 'Voice already exists. Use replace to overwrite')
        else:
            require(exists, 'Missing voice. Use create to add a new voice')
        if exists:
            old = self.pools['Voice'][slots[vi]]
            ids = refs(old, 'Beats')
            # Reject nested tuplets even on paths about to be discarded.
            self.starts(old)
            if op != 'append':
                for key in ids:
                    beat = self.pools['Beat'][key]
                    self.check_links(beat)
                    require(beat.find('GraceNotes') is None, 'Cannot replace grace groups')
                    for n in beat.findtext('Notes', '').split():
                        slide = get(self.pools['Note'][n], 'Slide', 'Flags', '0')
                        require(not int(slide) & 3, 'Cannot replace linked slides')
        if op == 'clear':
            require('beats' not in part and not part.get('fillRests'), 'Clear takes no beats or fillRests')
            slots[vi] = '-1'
        else:
            require(op in ('create', 'replace', 'append'), 'Unknown operation')
            require(part.get('beats') or part.get('fillRests'), 'Specify beats or explicit fillRests')
            if exists:
                voice = self.branch(bar, 'Voice', vi)
            else:
                voice = self.add(ET.Element('Voice'))
                self.enable |= vi > 0
            ids = ids if op == 'append' else []
            for spec in part.get('beats', []):
                ids.append(self.new_beat(staff, track, spec))
            used = sum((self.length(self.pools['Beat'][key]) for key in ids), Fraction())
            require(used <= capacity, f'Voice overflow: {used} of {capacity} ticks')
            if part.get('fillRests'):
                require(used < capacity or part.get('beats'), 'No missing time to fill')
                remaining = capacity - used
                for name, ticks in TICKS.items():
                    while remaining >= ticks:
                        ids.append(self.new_beat(staff, track, dict(notes=[], duration=name)))
                        remaining -= ticks
                require(not remaining, 'Use explicit rest durations to finish a tuplet or fractional remainder')
            field(voice, 'Beats', ' '.join(ids))
            slots[vi] = voice.get('id')
        one(bar, 'Voices').text = ' '.join(slots)


def write_voice(data, spans, root, tracks, request):
    editor = VoiceEditor(data, spans, root, tracks)
    for i, part in enumerate(request['parts'], 1):
        try:
            editor.write(part)
        except (KeyError, ValueError, IndexError, TypeError, AttributeError) as exc:
            where = f"track {part['track']} staff {part['staff']} bar {part['bar']} V{part['voice']}"
            raise ValueError(f"Part {i} ({where}): {exc}") from exc
    return editor.finish() + (enable_voices(editor) if editor.enable else [])
