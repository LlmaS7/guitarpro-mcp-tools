"""Exercise GPIF patches on synthetic archives with no music or desktop access."""
import io, json, struct, sys, unittest, zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from gpif import process

SCORE = 'Content/score.gpif'
STYLE = 'Content/BinaryStylesheet'
STRIP = ' '.join(['0.5']*11 + ['0.450', '0.65', '0.5', '0.5', '0.5'])
EFFECT = '<Effect id="EQ"><Parameters>0.50  0.3\t1</Parameters></Effect>'
SOUND = '<Sound><Name>Patch</Name><RSE><EffectChain>' + EFFECT*2 + '</EffectChain></RSE></Sound>'
XML = f"""<GPIF><GPVersion>8.1.3</GPVersion>
<Score><Title><![CDATA[A & B]]></Title><SubTitle/><Artist/><Album/>
<Words/><Music/><WordsAndMusic/><Tabber/><Instructions/><Copyright/><Notices/></Score>
<MasterTrack><Tracks>9 3</Tracks></MasterTrack>
<Tracks><Track id="3"><Name>Last</Name><Sounds>{SOUND}</Sounds></Track>
<Track id="9"><Name>First</Name>
<RSE><ChannelStrip version="E56"><Parameters>{STRIP}</Parameters></ChannelStrip></RSE>
<Sounds>{SOUND}{SOUND}</Sounds><!-- Preserve me --></Track></Tracks></GPIF>"""


def record(key, kind, value):
    name = key.encode()
    return bytes([len(name)]) + name + bytes([kind]) + value


def style(*entries):
    return struct.pack('>I', len(entries)) + b''.join(entries)


def archive(xml=XML, sheet=style()):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        z.comment = b'test'
        z.writestr(SCORE, xml.encode())
        if sheet is not None:
            z.writestr(STYLE, sheet)
        z.writestr('Content/Other', b'\xff\x01\x00')
    return out.getvalue()


def entry(raw, name):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        return z.read(name)


def tags(raw):
    return json.loads(process(raw, {'readTags': True}))


class GPIF(unittest.TestCase):
    def test_native_export_promotes_explicit_midi_even_with_an_rse_track(self):
        midi = '<AudioEngineState>MIDI</AudioEngineState>'
        rse = '<AudioEngineState>RSE</AudioEngineState>'
        for previous in (rse, midi):
            xml = XML.replace('<Name>First</Name>', midi + '<Name>First</Name>').replace(
                '<Name>Last</Name>', previous + '<Name>Last</Name>')
            raw = archive(xml)
            converted = process(raw, {'rseCopy': True})
            self.assertEqual(entry(converted, SCORE), xml.replace(midi, rse).encode())
            self.assertEqual(entry(raw, SCORE), xml.encode())
            self.assertEqual(entry(converted, STYLE), entry(raw, STYLE))
            self.assertEqual(entry(converted, 'Content/Other'), entry(raw, 'Content/Other'))
            self.assertEqual(process(converted, {'rseCopy': True}), converted)
        for unknown in ('', '<AudioEngineState>Unknown</AudioEngineState>', midi+rse):
            raw = archive(xml.replace(midi, unknown, 1))
            self.assertEqual(process(raw, {'rseCopy': True}), raw)

    def test_tags_and_master_order(self):
        raw = archive()
        self.assertEqual(tags(raw)['fields']['title'], 'A & B')
        fields = dict(subtitle='副标题', music='A & B', words='C', wordsAndMusic='D',
                      tabber='E', instructions='<G>', copyright='H', notices='I', track1='先')
        new = process(raw, fields)
        self.assertEqual(tags(new), dict(fields={**tags(raw)['fields'], **fields}, header={}, warnings=[]))
        self.assertIn('<Track id="9"><Name>先</Name>'.encode(), entry(new, SCORE))
        self.assertEqual(entry(new, STYLE), entry(raw, STYLE))
        with self.assertRaisesRegex(ValueError, 'Missing GPIF field'):
            process(raw, {'track3': 'absent'})

    def test_header_preserves_unrelated_records(self):
        before = record('Header/Title', 3, b'\0\x03old')
        unknown = [record('Other/' + str(kind), kind, b'\xfe'*n)
                   for kind, n in [(0,1), (1,4), (2,4), (4,8), (5,8), (6,16), (7,4)]]
        unknown.append(record('Other/名', 3, b'\0\x04abcd'))
        after = record('Header/Title', 3, b'\0\x03' + '名'.encode())
        raw = archive(sheet=style(unknown[0], before, *unknown[1:]))
        header = {'title': {'text': '名'}, 'subtitle': {'align': 'center', 'visible': True}}
        new = process(raw, {'header': header})
        self.assertEqual(tags(new)['header'], header)
        self.assertEqual(entry(new, STYLE), style(unknown[0], after, *unknown[1:],
                         record('Header/SubtitleAlignment', 1, b'\0\0\0\1'),
                         record('Header/drawSubtitle', 0, b'\1')))
        self.assertEqual(entry(new, SCORE), entry(raw, SCORE))
        self.assertEqual(entry(new, 'Content/Other'), entry(raw, 'Content/Other'))
        self.assertEqual(zipfile.ZipFile(io.BytesIO(new)).comment, b'test')

    def test_unsupported_styles_allow_metadata_only(self):
        key = record('Header/Artist', 3, b'\0\x01A')
        for sheet in [None, b'', style(key, key), style(key)[:-1], style() + b'\0',
                      style(record('Other', 9, b'')), style(record('Header/Artist', 1, b'\0'*4))]:
            with self.subTest(sheet=sheet):
                raw = archive(sheet=sheet)
                result = tags(process(raw, {'artist': 'B'}))
                self.assertEqual(result['fields']['artist'], 'B')
                self.assertIsNone(result['header'])
                self.assertTrue(result['warnings'])
                with self.assertRaises(ValueError):
                    process(raw, {'header': {'artist': {'text': 'C'}}})
        with self.assertRaisesRegex(ValueError, 'GPVersion'):
            process(archive(XML.replace('8.1.3', '7.0')), {'header': {'title': {'visible': True}}})

    def test_fractional_strip_and_targeted_effect(self):
        raw = archive()
        read = lambda data: json.loads(process(data, {'readMix': True}))[0]
        row = read(raw)
        self.assertEqual((row['name'], row['volume'], row['pan']), ('First', 10.4, 7.2))
        self.assertEqual(row['sounds'][1]['effects'][1], dict(id='EQ', parameters=[.5, .3, 1]))
        effect = dict(sound=2, effect=2, id='EQ', parameters=[.5, .66, 1])
        new = process(raw, {'mix': [dict(track=1, pan=7.75, volume=10.125, effects=[effect])]})
        actual = read(new)
        self.assertEqual((actual['pan'], actual['volume']), (7.75, 10.125))
        expected = XML.replace('0.450 0.65', '0.484375 0.6328125')
        prefix, suffix = expected.rsplit('0.3\t1', 1)
        self.assertEqual(entry(new, SCORE), (prefix + '0.66\t1' + suffix).encode())
        self.assertEqual(entry(new, STYLE), entry(raw, STYLE))

    def test_effect_only_and_ambiguous_inputs(self):
        effect = dict(sound=1, effect=1, id='EQ', parameters=[.5, .42, 1])
        changes = {'mix': [dict(track=2, effects=[effect])]}
        new = process(archive(), changes)  # This track has no E56 strip.
        self.assertEqual(entry(new, SCORE), XML.replace('0.3\t1', '0.42\t1', 1).encode())
        for xml in [XML.replace('<EffectChain>', '<EffectChain/><EffectChain>'),
                    XML.replace('</Parameters>', '</Parameters><Parameters/>'),
                    XML.replace('9 3', '9 9')]:
            with self.assertRaises(ValueError):
                process(archive(xml), changes)
        for edit in [dict(track=2, volume=8), dict(track=1, volume=16.1), dict(track=1, pan=-1)]:
            with self.assertRaises(ValueError):
                process(archive(), {'mix': [edit]})

    def test_invalid_effects_do_not_change_chains(self):
        raw = archive()
        edit = dict(sound=1, effect=1, id='EQ', parameters=[.1, .2, .3])
        for change in [dict(sound=3), dict(effect=0), dict(id='new'), dict(parameters=[.1]),
                       dict(parameters=[.1, -1, .2]), dict(parameters=[.1, True, .2])]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                process(raw, {'mix': [dict(track=1, effects=[{**edit, **change}])]})
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            process(raw, {'mix': [dict(track=1, effects=[edit, edit])]})
        for params in ['NaN', 'x', '<Nested/>', '']:
            raw = archive(XML.replace('0.50  0.3\t1', params))
            chain = json.loads(process(raw, {'readMix': True}))[0]['sounds'][0]['effects']
            self.assertIsNone(chain[0]['parameters'])
            with self.assertRaises(ValueError):
                process(raw, {'mix': [dict(track=1, effects=[edit])]})

    def test_preflight(self):
        for bad in ['<!DOCTYPE GPIF>' + XML, XML.replace('<Title>', '<Title/><Title>'),
                    XML.replace('<Name>Last', '<Name/><Name>Last'), '<x>'*129 + '</x>'*129]:
            with self.assertRaises(ValueError):
                process(archive(bad), {})


if __name__ == '__main__':
    unittest.main()
