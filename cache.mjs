// Local maintenance only. Do not expose deletion through the MCP server.
import fs from 'node:fs'
import path from 'node:path'
import {source} from './engine.mjs'
import {excerpt,referenceAnchors} from './audition.mjs'
import {hash,renderer,auditionKeys} from './render.mjs'
import {analyzeWav} from './wav.mjs'
import {storage} from './workspace.mjs'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const digest=/^[a-f0-9]{64}$/
const metadata=/^\.gp-(render|ranges)-([a-f0-9]{64})\.json$/
const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')

function check(ok,what){
  if(!ok) throw Error('Unsafe, changed or unverified cache input: '+what)
}

// Windows TEMP often uses an 8.3 alias. Verify every ancestor without following
// links, then use the full spelling for all subsequent path comparisons.
function cacheRoot(){
  const root=storage().base
  for(let dir=root;;dir=path.dirname(dir)){
    const st=fs.lstatSync(dir)
    check(st.isDirectory()&&!st.isSymbolicLink(),dir)
    if(dir===path.dirname(dir)) break
  }
  return fs.realpathSync.native(root)
}

function clean(args){
  const apply=args[0]==='--apply'
  const refs=[...new Set(args.slice(apply?1:0))]
  if(!refs.length||refs.some(x=>x.startsWith('-')))
    throw Error('Usage: npm run cache -- [--apply] <inbox.gp | output-UUID> ...')
  const home=cacheRoot()
  const inbox=path.join(home,'inbox'),output=path.join(home,'output')
  for(const dir of [inbox,output])
    check(fs.lstatSync(dir).isDirectory()&&!path.relative(dir,fs.realpathSync.native(dir)),dir)

  // Snapshot only ordinary, single-link files. Recheck the plan before unlinking.
  const stamps=new Map()
  function regular(file,limit=Infinity){
    const st=fs.lstatSync(file,{bigint:true})
    const token=[st.dev,st.ino,st.size,st.ctimeNs,st.mtimeNs].join('/')
    check(st.isFile()&&st.nlink===1n&&st.size<=limit&&!path.relative(file,fs.realpathSync.native(file))&&
      (!stamps.has(file)||stamps.get(file)===token),file)
    stamps.set(file,token)
    return Number(st.size)
  }
  const scores=new Map(),paths=new Set(),sizes=new Set()
  for(const ref of refs){
    const id=uuid.test(ref)
    check(id||(/^[^\\/:*?"<>|\x00-\x1f]{1,177}\.gp$/i.test(ref)&&
      !/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(ref)),ref)
    const file=id?path.join(output,ref+'.gp'):path.join(inbox,ref)
    regular(file,16*1024**2)
    if(id) regular(path.join(output,ref+'.json'),16*1024**2)
    const {bytes,score}=source(ref)
    paths.add(fs.realpathSync.native(file))
    sizes.add(bytes.length)
    scores.set(hash(bytes),{file,tracks:score.tracks.length})
  }

  // Identical scores share *all* their cache keys, including full renders.
  const listing=dir=>fs.readdirSync(dir).filter(x=>metadata.test(x)||/\.gp$/i.test(x)).sort()
  const names=listing(output),inputs=listing(inbox)
  const initial=scores.size
  for(const [dir,files] of [[output,names],[inbox,inputs]]){
    for(const name of files){
      if(!/\.gp$/i.test(name)||(dir===output&&!uuid.test(name.slice(0,-3)))) continue
      const file=path.join(dir,name)
      if(sizes.has(regular(file))&&!paths.has(fs.realpathSync.native(file)))
        scores.delete(hash(fs.readFileSync(file)))
    }
  }
  const backends=['preview','gp8'].map(mode=>({mode,...renderer(mode,{})}))
  const groups=new Map()
  const hints=new Set(names.filter(n=>n.startsWith('.gp-ranges-')))
  for(const [sha,{file,tracks}] of scores){
    let policy
    for(const r of backends) for(let i=0;i<=tracks;i++){
      const track=i||undefined
      for(const isolated of [false,true]){
        const keys=auditionKeys(r,sha,track,isolated)
        if(!hints.has('.gp-ranges-'+keys.group+'.json')) continue
        policy??=referenceAnchors(fs.readFileSync(file),{python})!==null
        // A legacy recording-backed hint cannot be verified with today's
        // stripped archive. Keep all its entries as unselected owners.
        if(policy===isolated) groups.set(keys.group,{file,r,track,keys})
      }
    }
  }
  const pointers=new Map(),wavs=new Set(),shared=new Set(),owned=new Map()
  const files=[]
  let totalBytes=0
  for(const name of names){
    const match=name.match(metadata)
    if(!match) continue
    const [,kind,key]=match,file=path.join(output,name)
    const size=regular(file,kind==='render'?8192:32768)
    const data=JSON.parse(fs.readFileSync(file,'utf8'))
    if(kind==='render'){
      const r=data.mode==='listen'?{mode:'listen'}:backends.find(x=>x.mode===data.mode)
      check(r&&data.key===key&&typeof data.sha256==='string'&&digest.test(data.sha256)&&typeof data.file==='string'&&
        uuid.test(data.file.slice(0,36))&&data.file.slice(36)==='.'+r.mode+'.wav'&&!wavs.has(data.file),name)
      wavs.add(data.file)
      pointers.set(key,{name,size,data})
      // Ignore older backend stamps and GP8 epochs, even with the same score hash.
      if(r.mode!=='listen'&&scores.has(data.scoreSha256)&&key===r.key('full',data.scoreSha256,data.track)){
        check(data.source===r.source&&(data.track===undefined||r.mode==='preview'&&
          Number.isSafeInteger(data.track)&&data.track>=1&&data.track<=scores.get(data.scoreSha256).tracks),name)
        owned.set(key,{mode:r.mode,full:true})
      }
      continue
    }
    check(Array.isArray(data)&&data.length>0&&data.length<=64,name)
    const group=groups.get(key)
    const bytes=group&&fs.readFileSync(group.file)
    for(const x of data){
      check(typeof x.key==='string'&&digest.test(x.key)&&[x.from,x.to,x.start,x.end].every(Number.isSafeInteger)&&
        0<=x.start&&x.start<=x.from&&x.from<x.to&&x.to<=x.end&&x.from-x.start<=4&&x.to-x.from<=16&&x.end-x.to<=1,name)
      if(!group){shared.add(x.key);continue}
      // A range index is only a hint. Rebuild the exact disposable excerpt
      // before trusting that this key belongs to one of the selected scores.
      const {r,track,keys}=group
      const part=excerpt([bytes],{start:x.start,end:x.end,track},{python})
      check(x.key===keys.key(part,x.from-x.start,x.to-x.from),name)
      owned.set(x.key,{mode:r.mode,full:false})
    }
    if(group){files.push(name);totalBytes+=size}
  }
  for(const [key,{mode,full}] of owned){
    if(shared.has(key)) continue
    const p=pointers.get(key)
    check(p,key)
    const {name,size,data}=p
    check(data.mode===mode&&(full||data.scoreSha256===undefined&&typeof data.batched==='boolean'),name)
    const wav=path.join(output,data.file)
    const bytes=regular(wav,128*1024**2)
    const audio=fs.readFileSync(wav)
    check(hash(audio)===data.sha256&&audio.readUInt32LE(4)+8===bytes,name)
    const info=analyzeWav(audio,{durationMs:1})
    check(Number.isSafeInteger(data.durationMs)&&(full
      ? info.totalMs===data.durationMs&&info.channels===data.channels&&info.sampleRate===data.sampleRate
      : Math.abs(info.totalMs-data.durationMs)<=15),name)
    files.push(name,data.file)
    totalBytes+=size+bytes
  }
  if(apply){
    check(cacheRoot()===home,'data directory')
    check(JSON.stringify([listing(output),listing(inbox)])===JSON.stringify([names,inputs]),'directory contents')
    for(const file of stamps.keys()) regular(file)
    for(const name of files){
      const file=path.join(output,name)
      regular(file)
      fs.unlinkSync(file)
    }
  }
  return {dryRun:!apply,output,files,totalBytes,sharedScores:initial-scores.size,
    sharedRenders:[...owned.keys()].filter(key=>shared.has(key)).length}
}

try{
  console.log(JSON.stringify(clean(process.argv.slice(2)),null,2))
}catch(e){
  console.error(e.message)
  process.exitCode=1
}
