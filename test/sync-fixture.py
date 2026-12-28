"""Synthetic GP8 backing tracks for score-time tests, never imported by the server."""
import io
import json
import struct
import sys
import wave
import xml.etree.ElementTree as ET
import zipfile

score = 'Content/score.gpif'
asset = 'Content/Assets/impulse.wav'

def pulse():
    # The media sample rate differs from the 44.1 kHz GPIF time unit.
    out = io.BytesIO()
    with wave.open(out, 'wb') as w:
        w.setparams((1, 2, 16000, 0, 'NONE', 'NONE'))
        data = bytearray(16000 * 2 * 5)
        struct.pack_into('<h', data, 16000 * 2, 30000)
        w.writeframes(data)
    return out.getvalue()

def attach(src, dst, opts):
    with zipfile.ZipFile(src) as z, zipfile.ZipFile(dst, 'x', zipfile.ZIP_DEFLATED) as out:
        root = ET.fromstring(z.read(score))
        track = ET.SubElement(root, 'BackingTrack')
        add = ET.SubElement
        add(track, 'Source').text = 'Local'
        add(track, 'Enabled').text = 'true' if opts.get('enabled', True) else 'false'
        add(track, 'AssetId').text = '0'
        add(track, 'FramePadding').text = str(opts.get('padding', -11025))
        assets = add(root, 'Assets')
        entry = add(assets, 'Asset', id='0')
        add(entry, 'OriginalFilePath').text = 'do-not-resolve.wav'
        add(entry, 'EmbeddedFilePath').text = asset
        autos = root.find('MasterTrack/Automations')
        for bar, frame in enumerate(opts.get('frames', [0, 92610])):
            item = add(autos, 'Automation')
            add(item, 'Type').text = opts.get('kind', 'SyncPoint')
            add(item, 'Linear').text = 'false'
            add(item, 'Bar').text = str(bar)
            add(item, 'Position').text = '0'
            data = add(item, 'Value')
            add(data, 'BarIndex').text = str(bar)
            add(data, 'BarOccurrence').text = '0'
            add(data, 'ModifiedTempo').text = '114.2857143'
            add(data, 'OriginalTempo').text = '120'
            add(data, 'FrameOffset').text = str(frame)
        if opts.get('ramp'):
            autos[0].find('Linear').text = 'true'
        if opts.get('flag'):
            add(root.find('MasterBars/MasterBar'), opts['flag'])
        if opts.get('shared'):
            add(root.find('Tracks/Track'), 'AssetId').text = '0'
        for item in z.infolist():
            out.writestr(item, ET.tostring(root) if item.filename == score else z.read(item))
        out.writestr(asset, pulse())

def verify(src, patched):
    with zipfile.ZipFile(src) as a, zipfile.ZipFile(patched) as b:
        assert a.namelist() == b.namelist()
        for name in a.namelist():
            if name != score:
                assert a.read(name) == b.read(name)
        first, second = [ET.fromstring(z.read(score)) for z in (a, b)]
        for tag in ('MasterTrack', 'BackingTrack', 'Assets'):
            assert ET.tostring(first.find(tag)) == ET.tostring(second.find(tag))

def check_excerpt():
    with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
        assert asset not in z.namelist()
        root = ET.fromstring(z.read(score))
        assert all(root.find('.//' + tag) is None for tag in ('BackingTrack', 'EmbeddedFilePath', 'AssetId', 'Asset'))
        assert not root.findall('.//Automation[Type="SyncPoint"]')
        assert root.findall('MasterTrack/Automations/Automation[Type="Tempo"]')

if __name__ == '__main__':
    if sys.argv[1] == 'attach':
        attach(sys.argv[2], sys.argv[3], json.loads(sys.argv[4]))
    elif sys.argv[1] == 'verify':
        verify(sys.argv[2], sys.argv[3])
    elif sys.argv[1] == 'pulse':
        sys.stdout.buffer.write(pulse())
    else:
        check_excerpt()
