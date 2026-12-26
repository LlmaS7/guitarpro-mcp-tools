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

def read(raw):
    process(raw, {})  # Same archive, encoding, DTD and nesting guards as all GP imports.
    z = zipfile.ZipFile(io.BytesIO(raw))
    root = ET.fromstring(z.read(SCORE))
    check(root.tag == 'GPIF' and not root.findall('./AudioTracks/*'), 'External audio tracks unsupported')
    check(not any(root.find('.//'+tag) is not None for tag in
                  ['Repeat','AlternateEndings','Directions','SimileMark','Anacrusis','Fermatas','FreeTime','SyncPoint']),
          'Auditions require linear playback without repeats, fermatas or pickups')
    return z,root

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

def automate(node, start, end, offset, master):
    autos = get(node,'Automations')
    items = []
    for item in autos:
        kind = item.findtext('Type')
        pos = float(item.findtext('Position','0'))
        bar = int(item.findtext('Bar'))
        check(kind in (['Tempo'] if master else ['Sound','Volume','Pan','Balance']) and
              item.findtext('Linear','false').lower()=='false' and 0<=pos<=1 and bar>=0,
              'Unsupported automation or ramp')
        if kind == 'Tempo':
            value = item.findtext('Value','').split()
            check(pos==0 and len(value) in (1,2) and (len(value)==1 or value[1]=='2') and
                  0<int(value[0])<=1000, 'Expected quarter-note tempo at bar boundaries')
        items.append((bar,pos,kind,item))
    autos.clear()
    # Carry the latest preceding state, then retain all changes inside the range.
    prior, during = {}, []
    for bar,pos,kind,item in sorted(items,key=lambda a:a[:2]):
        if bar<start or (bar==start and pos==0):
            prior[kind] = item
        elif bar<end:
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
    z,first = sources[0]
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
    for variant,(_,root) in enumerate(sources):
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
        check(0<=start<end<=len(bars),'Bar outside score')
        offset = len(masters)
        auto = automate(root.find('MasterTrack'),start,end,offset,True)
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
            automate(t,start,end,offset,False)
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

        for b in bars[start:end]:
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
        sys.stdout.buffer.write(build(scores,args))
    except Exception as e:
        sys.exit(str(e))
