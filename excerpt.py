"""Build disposable, linear GPIF audition scores. Never rewrite an input file."""
import io, sys, json, zipfile, struct, copy
import xml.etree.ElementTree as ET
from gpif import process

SCORE = 'Content/score.gpif'
pools = ['Bars', 'Voices', 'Beats', 'Notes', 'Rhythms']
def check(ok, reason):
    if not ok:
        raise ValueError(reason + '. Use gp_render + gp_listen for this score')

def get(parent, tag):
    node = parent.find(tag)
    if node is None:
        node = ET.SubElement(parent, tag)
    return node

def tempo(item, bar):
    value = item.findtext('Value', '').split()
    try:
        unit = int(value[1]) if len(value)==2 else 2
        speed = float(value[0]) * (1, .5, 1, 1.5, 2, 3)[unit]
    except (ValueError, IndexError):
        raise ValueError(f'Invalid tempo at bar {bar+1}')
    check(len(value) in (1,2) and 0<=unit<=5 and 0<speed<=1000,
          f'Invalid tempo unit or BPM at bar {bar+1}')
    check(item.findtext('Linear','false').lower()=='false' and float(item.findtext('Position','0'))==0,
          f'Unsupported tempo ramp or mid-bar change at bar {bar+1}')
    return speed

def playback(root):
    """One bounded visit list drives both time queries and disposable excerpts."""
    physical = root.findall('MasterBars/MasterBar')
    start, opened = 0, False
    order, spans, changes = [], [], {}
    check(0 < len(physical) <= 10000, 'Expected 1–10000 score bars')
    check(root.find('MasterTrack/Anacrusis') is None, 'Non-linear playback: Anacrusis at bar 1')
    for i, bar in enumerate(physical):
        for tag in ('AlternateEndings','Directions','SimileMark','Anacrusis','Fermatas','FreeTime'):
            check(bar.find('.//'+tag) is None, f'Non-linear playback: {tag} at bar {i+1}')
        try:
            top, bottom = bar.findtext('Time','').split('/')
            values = [int(v) for v in top.split('+')]
            span = sum(values)*4/int(bottom)
            check(min(values)>0 and 0<span<=1024, f'Invalid meter at bar {i+1}')
        except (ValueError,ZeroDivisionError,OverflowError):
            raise ValueError(f'Invalid time signature at bar {i+1}')
        spans.append(span)
        order.append(i)
        repeat = bar.find('Repeat')
        if repeat is None:
            continue
        begins = repeat.get('start') == 'true'
        ends = repeat.get('end') == 'true'
        check(len(bar.findall('Repeat'))==1 and (begins or ends),
              f'Non-linear playback: invalid Repeat at bar {i+1}')
        if begins:
            check(not opened, f'Nested Repeat at bar {i+1}')
            opened, start = True, i
        if ends:
            count = int(repeat.get('count','2'))
            check(2<=count<=128 and len(order)+(i-start+1)*(count-1)<=10000,
                  f'Repeat expansion exceeds playback limits at bar {i+1}')
            order.extend(list(range(start,i+1))*(count-1))
            opened, start = False, i+1
    check(not opened, f'Unclosed Repeat starting at bar {start+1}')
    check(len(order)<=10000, 'Over 10000 playback bars')
    for auto in root.findall('MasterTrack/Automations/Automation'):
        if auto.findtext('Type') == 'Tempo':
            i = int(auto.findtext('Bar'))
            check(i not in changes, f'Duplicate tempo at bar {i+1}')
            changes[i] = tempo(auto,i)
    check(0 in changes,'Missing initial tempo at bar 1')
    rows, visits = [], [0]*len(physical)
    beat, ms, bpm = 0, 0, changes[0]
    for i in order:
        visits[i] += 1
        bpm = changes.get(i,bpm)
        duration = spans[i]*60000/bpm
        rows.append(dict(bar=i+1,occurrence=visits[i],playbackBar=len(rows)+1,
                         span=spans[i],beat=beat,bpm=bpm,scoreMs=ms,durationMs=duration))
        ms += duration
        beat += spans[i]
    return rows

def detach_reference(root, rows):
    """Extract physical and unfolded markers before stripping disposable GPIF."""
    tracks = root.findall('BackingTrack')
    check(len(tracks) <= 1, 'Multiple backing tracks')
    track = tracks[0] if tracks else None
    autos = root.find('MasterTrack/Automations')
    points = [a for a in root.findall('MasterTrack/Automations/Automation')
              if a.findtext('Type', '').strip() == 'SyncPoint']
    if not tracks and not points:
        return None

    # GPIF positions use 44100 frames per second, independent of the media.
    # Never project beyond a marker or interpret repeat visits as score bars.
    anchors = []
    try:
        padding = int(track.findtext('FramePadding', '0')) if tracks else 0
        by_visit = {(r['bar']-1,r['occurrence']-1):r for r in rows}
        for item in points:
            bar = int(item.findtext('Bar', ''))
            pos = float(item.findtext('Position', '0'))
            index = int(item.findtext('Value/BarIndex', str(bar)))
            visit = int(item.findtext('Value/BarOccurrence', '0'))
            frame = int(item.findtext('Value/FrameOffset', '')) - padding
            row = by_visit.get((index,visit))
            if not (row and bar in (index,row['playbackBar']-1) and 0<=pos<=1 and abs(frame)<=2**32):
                raise ValueError()
            anchors.append(dict(bar=index+1,occurrence=visit+1,playbackBar=row['playbackBar'],
                                position=pos,timeMs=round(frame*1000/44100,6)))
        anchors.sort(key=lambda a:a['playbackBar']+a['position'])
        for a,b in zip(anchors,anchors[1:]):
            if a['playbackBar']+a['position'] >= b['playbackBar']+b['position'] or a['timeMs'] >= b['timeMs']:
                raise ValueError()
    except ValueError:
        anchors.clear()  # Still safe to play the score, without a claimed mapping.
    for item in points:
        check(item.findtext('Linear', 'false').strip().lower() == 'false' and
              len(item.findall('Type')) == 1, 'Ambiguous sync automation or ramp')
    if points:
        remove = set(points)
        autos[:] = [e for e in autos if e not in remove]

    if track is not None:
        asset_id = track.findtext('AssetId', '').strip()
        root.remove(track)
        assets = root.find('Assets')
        if asset_id and assets is not None:
            matches = [e for e in assets.findall('Asset') if e.get('id') == asset_id]
            check(len(matches) <= 1, 'Ambiguous backing audio asset')
            if matches:
                entry = matches[0]
                path = entry.findtext('EmbeddedFilePath', '').strip()
                assets.remove(entry)
                check(not any((n.text or '').strip() == asset_id for n in root.iter('AssetId'))
                      and not any(path and (n.text or '').strip() == path for n in root.iter('EmbeddedFilePath')),
                      'Backing audio asset shared by another element')
            if not len(assets):
                root.remove(assets)
    return anchors

def read(raw, probe=False):
    process(raw, {})  # Same archive, encoding, DTD and nesting guards as all GP imports.
    z = zipfile.ZipFile(io.BytesIO(raw))
    root = ET.fromstring(z.read(SCORE))
    check(root.tag == 'GPIF' and not root.findall('./AudioTracks/*'), 'External audio tracks unsupported')
    rows = playback(root)
    for tag in ('AlternateEndings','Directions','SimileMark','Anacrusis','Fermatas','FreeTime','SyncPoint'):
        check(root.find('.//'+tag) is None, 'Auditions require linear playback, found '+tag)
    check(len(root.findall('MasterTrack')) == 1 and len(root.findall('MasterTrack/Automations')) <= 1,
          'Ambiguous master track or automation lists')
    repeated = len(rows) > len(root.find('MasterBars'))
    anchors = detach_reference(root,rows)
    meta = dict(rows=rows,repeated=repeated,points=anchors)
    if probe == 'timeline':
        return meta
    # This minimal archive does not copy media. Never leave dangling references
    # or silently drop an unrelated asset that another GPIF element still uses.
    check(all(root.find('.//'+tag) is None for tag in ('BackingTrack','AssetId','EmbeddedFilePath')),
          'Other embedded or linked assets are unsupported for auditions')
    if probe:
        # A full WAV hit must not bypass the same automation restrictions.
        automation_items(root.find('MasterTrack'), True)
        for track in root.findall('Tracks/Track'):
            automation_items(track, False)
        return meta
    return z,root,rows if repeated else None

def archive(z, root, tracks):
    # New view counts for the throwaway parts. One standard staff view per part.
    be = lambda v: struct.pack('>I',v)
    parts = be(tracks+1) + b'\0' + be(tracks) + b'\1'*tracks + (b'\0'+be(1)+b'\1')*tracks + be(1)
    layout = be(4) + b'\0\0' + b'\xff'*(2*tracks)
    out = io.BytesIO()
    with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED) as dst:
        def put(name,data):
            dst.writestr(zipfile.ZipInfo(name),data,compress_type=zipfile.ZIP_DEFLATED)
        for name in ['VERSION','Content/','Content/BinaryStylesheet']:
            if name in z.namelist():
                put(name,z.read(name))
        put('Content/PartConfiguration',parts)
        put('Content/LayoutConfiguration',layout)
        put(SCORE,ET.tostring(root,encoding='utf-8',xml_declaration=True))
    return out.getvalue()

def automation_items(node, master):
    check(len(node.findall('Automations')) <= 1, 'Ambiguous automation lists')
    items = []
    for item in node.findall('Automations/*'):
        kind = item.findtext('Type')
        check(item.tag == 'Automation' and len(item.findall('Type')) == 1 and
              kind in (['Tempo'] if master else ['Sound','Volume','Pan','Balance']) and
              item.findtext('Linear','false').lower() == 'false',
              'Unsupported automation or ramp: '+str(kind))
        pos = float(item.findtext('Position','0'))
        bar = int(item.findtext('Bar'))
        check(0<=pos<=1 and bar>=0, 'Unsupported automation position')
        if kind == 'Tempo':
            tempo(item,bar)
        items.append((bar,pos,kind,item))
    return items

def automate(node, start, end, offset, master, visits=None):
    autos = get(node,'Automations')
    items = automation_items(node,master)
    autos.clear()
    if visits:
        by_bar = {}
        for bar,pos,kind,item in items:
            by_bar.setdefault(bar,[]).append((pos,kind,item))
        items = []
        for i,row in enumerate(visits[:end]):
            for pos,kind,item in by_bar.get(row['bar']-1,[]):
                if len(items)>=100000:
                    raise ValueError('Too many unfolded automations')
                items.append((i,pos,kind,item))
    # Carry the latest preceding state, then retain all changes inside the range.
    prior, during = {}, []
    for bar,pos,kind,item in sorted(items,key=lambda a:a[:2]):
        if bar<start or (bar==start and pos==0):
            prior[kind] = item
        elif bar<end:
            if visits:
                item = copy.deepcopy(item)
            get(item,'Bar').text = str(offset+bar-start)
            during.append(item)
    if master:
        check('Tempo' in prior, 'Missing initial tempo')
    for item in prior.values():
        get(item,'Bar').text = str(offset)
        get(item,'Position').text = '0'
        autos.append(item)
    autos.extend(during)
    return autos

def build(raws, params):
    sources = [read(raw) for raw in raws]
    z,first,_ = sources[0]
    result = copy.deepcopy(first)
    for tag in ['Tracks','MasterBars',*pools]:
        get(result,tag).clear()
    conductor = result.find('MasterTrack')
    tempos = get(conductor,'Automations')
    tempos.clear()
    # Ignore score credits, page breaks and ZIP timestamps in the excerpt key.
    get(result,'Score').clear()
    get(result.find('Score'),'Title').text = 'Audition'
    def master_settings(root):
        node = copy.deepcopy(root.find('MasterTrack'))
        for tag in ['Tracks','Automations']:
            get(node,tag).clear()
        for item in node.iter():
            item.tail = None
            if not (item.text or '').strip(): item.text = None
        return ET.tostring(node)

    masters = result.find('MasterBars')
    tracks = result.find('Tracks')
    groups = []
    clefs = []
    for variant,(_,root,visits) in enumerate(sources):
        check(master_settings(root)==master_settings(first), 'Master effects differ between variants')
        index = {t.get('id'):t for t in root.find('Tracks')}
        order = root.findtext('MasterTrack/Tracks').split()
        check(0<len(order)<=16 and len(index)==len(order) and set(index)==set(order),'Ambiguous track order')
        solo = params.get('track')
        check(solo is None or 1<=solo<=len(order),'Track outside score')
        selected = [solo-1] if solo else range(len(order))
        has_solo = any(t.findtext('PlaybackState')=='Solo' for t in index.values())
        start = params['start']
        end = params['ends'][variant] if 'ends' in params else params['end']
        bars = root.find('MasterBars')
        check(0<=start<end<=len(visits or bars),'Bar outside score')
        offset = len(masters)
        auto = automate(root.find('MasterTrack'),start,end,offset,True,visits)
        tempos.extend(auto)
        first_track = len(tracks)
        for i in selected:
            t = index[order[i]]
            check(len(t.findall('./Staves/Staff'))==1,'Auditions expect one staff per track')
            check(t.findtext('PlaybackState','Default') in ['Default','Mute','Solo'],'Unknown track playback state')
            enabled = solo or t.findtext('PlaybackState','Default') == ('Solo' if has_solo else 'Default')
            get(t,'PlaybackState').text = 'Default' if enabled else 'Mute'
            t.set('id',str(len(tracks)))
            get(t,'SystemsLayout').text = ''
            # A variation is not a physical MIDI port. GP8 can exit while
            # loading fictitious ports 3/4. Keep each source device and
            # rotate channel pairs, reserving GM 10 for percussion. Takes
            # are strictly sequential, so larger batches can reuse channels.
            midi = t.find('MidiConnection')
            if variant and midi is not None:
                channels = [str(n) for n in range(16) if n != 9]
                old = [midi.findtext(k) for k in ('PrimaryChannel', 'SecondaryChannel')]
                if all(v in channels for v in old):
                    for tag, v in zip(('PrimaryChannel', 'SecondaryChannel'), old):
                        get(midi, tag).text = channels[(channels.index(v) + 2*first_track) % len(channels)]
            automate(t,start,end,offset,False,visits)
            tracks.append(t)
        check(len(tracks)<=24,'Too many tracks in one pass')
        # Rebuild just the reachable notation graph with globally unique integer IDs.
        tables = {k:{n.get('id'):n for n in root.findall('./'+k+'/*')} for k in pools}
        seen = {k:{} for k in pools}
        def remap(pool, old):
            if old=='-1':
                return old
            if old in seen[pool]:
                return seen[pool][old]
            check(old in tables[pool], 'Missing '+pool+' reference')
            x = tables[pool][old]
            target = result.find(pool)
            new = str(len(target))
            x.set('id',new)
            seen[pool][old] = new
            target.append(x)
            for tag in {'Bars':['Voices'],'Voices':['Beats'],'Beats':['Notes']}.get(pool,[]):
                if x.findtext(tag):
                    x.find(tag).text = ' '.join(remap(tag,k) for k in x.findtext(tag).split())
            if pool=='Bars':
                # GP8 uses four voice slots. alphaTab needs the same number on
                # both sides of a transition to an empty placeholder measure.
                voices = x.findtext('Voices','').split()
                check(1<=len(voices)<=4,'Invalid voice count')
                x.find('Voices').text = ' '.join(voices+['-1']*(4-len(voices)))
            if pool=='Beats':
                rhythm = x.find('Rhythm')
                rhythm.set('ref',remap('Rhythms',rhythm.get('ref')))
            return new

        selected_bars = (copy.deepcopy(bars[r['bar']-1]) for r in visits[start:end]) if visits else bars[start:end]
        for b in selected_bars:
            for marker in b.findall('Repeat'):
                b.remove(marker)
            refs = b.findtext('Bars').split()
            check(len(refs)==len(order) and '-1' not in refs,'Inconsistent staves')
            if len(masters)==offset:
                clefs.extend(tables['Bars'][refs[i]].findtext('Clef','G2') for i in selected)
            b.find('Bars').text = ' '.join(remap('Bars',refs[i]) for i in selected)
            groups.append(first_track)
            masters.append(b)
        if variant+1<len(sources):
            # Two seconds of rest isolate releases and delays between takes.
            tempos.append(ET.fromstring(f'<Automation><Type>Tempo</Type><Linear>false</Linear><Bar>{len(masters)}</Bar>'
                                        '<Position>0</Position><Visible>false</Visible><Value>120 2</Value></Automation>'))
            gap = copy.deepcopy(masters[-1])
            gap.find('Time').text = '4/4'
            gap.find('Bars').text = ''
            masters.append(gap)
            groups.append(0)

    get(conductor,'Tracks').text = ' '.join(str(i) for i in range(len(tracks)))
    for bar,group in zip(masters,groups):
        refs = bar.findtext('Bars').split()
        row = []
        for i,clef in enumerate(clefs):
            if group<=i<group+len(refs):
                row.append(refs[i-group])
            else:
                bars = result.find('Bars')
                row.append(str(len(bars)))
                blank = ET.SubElement(bars,'Bar',id=row[-1])
                ET.SubElement(blank,'Voices').text = '-1 -1 -1 -1'
                ET.SubElement(blank,'Clef').text = clef
        bar.find('Bars').text = ' '.join(row)
    return archive(z,result,len(tracks))

if __name__=='__main__':
    try:
        inp = sys.stdin.buffer
        args = json.loads(inp.readline())
        scores = [inp.read(n) for n in args['sizes']]
        if args.get('probe'):
            sys.stdout.buffer.write(json.dumps(read(scores[0], probe=args['probe'])).encode())
        else:
            sys.stdout.buffer.write(build(scores,args))
    except Exception as e:
        sys.exit(str(e))
