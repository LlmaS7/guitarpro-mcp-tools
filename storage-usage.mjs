import fs from 'node:fs'
import path from 'node:path'
import {safeDir,uuidPattern} from './workspace.mjs'

// Limit both directory enumeration and receipt reads. Never open a WAV or score.
const pointer=/^\.gp-(?:render-([a-f0-9]{64})|retired-([a-f0-9-]{36}))\.json$/
const wav=/^([a-f0-9-]{36})\.(gp8|preview|listen)\.wav$/
const maxReceipt=8192

function readReceipt(file,stat){
  if(stat.size>maxReceipt) throw Error('Oversized receipt')
  const {O_RDONLY,O_NOFOLLOW=0,O_NONBLOCK=0}=fs.constants
  const fd=fs.openSync(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  try{
    const s=fs.fstatSync(fd,{bigint:true})
    if(!s.isFile()||s.nlink!==1n||s.dev!==stat.dev||s.ino!==stat.ino||s.size!==stat.size)
      throw Error('Receipt changed')
    const data=Buffer.alloc(Number(s.size))
    if(fs.readSync(fd,data)!==data.length) throw Error('Short read')
    return JSON.parse(data.toString('utf8'))
  }finally{fs.closeSync(fd)}
}

// A bounded snapshot of logical bytes. Marked clips are a subset of output,
// not a promise that cleanup can reclaim them. Hash checks belong to sweep().
export function storageUsage(base){
  const result={inboxBytes:0,outputBytes:0,jobsBytes:0,temporaryClipBytes:0,temporaryClips:0,partial:false}
  const files=new Map(),clips=new Map()
  let receipts=256
  function inspect(name,file,stat){
    if(wav.test(name)){
      const identity=[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/')
      files.set(name,{identity,size:Number(stat.size)})
      return
    }
    const match=pointer.exec(name)
    if(!match) return
    if(receipts--<=0){result.partial=true;return}
    const r=readReceipt(file,stat)
    const target=typeof r?.file==='string'&&wav.exec(r.file)
    if(!target||!uuidPattern.test(target[1])||target[2]!==r.mode||
      (match[1]?match[1]!==r.key:match[2]!==target[1])) throw Error('Invalid receipt')
    if(r.temporary!=='gp-audition-1') return
    if(r.scoreSha256!==undefined||typeof r.identity!=='string') throw Error('Invalid clip marker')
    clips.set(r.file,r.identity)
  }
  for(const folder of ['inbox','output','jobs']){
    let entries=2048,dirs=32
    function scan(dir,depth){
      if(dirs--<=0||depth>6){result.partial=true;return}
      const handle=fs.opendirSync(safeDir(dir))
      try{
        let item
        while((item=handle.readSync())){
          if(entries--<=0){result.partial=true;break}
          const file=path.join(dir,item.name)
          try{
            const stat=fs.lstatSync(file,{bigint:true})
            if(stat.isDirectory()) scan(file,depth+1)
            else if(stat.isFile()&&stat.nlink===1n){
              result[folder+'Bytes']+=Number(stat.size)
              if(folder==='output'&&depth===0) inspect(item.name,file,stat)
            }else result.partial=true
          }catch{result.partial=true}
        }
      }finally{handle.closeSync()}
    }
    try{scan(path.join(base,folder),0)}
    catch(e){if(e.code!=='ENOENT') result.partial=true}
  }
  for(const [name,identity] of clips){
    const wavFile=files.get(name)
    if(wavFile?.identity!==identity){result.partial=true;continue}
    result.temporaryClipBytes+=wavFile.size
    result.temporaryClips++
  }
  result.totalBytes=result.inboxBytes+result.outputBytes+result.jobsBytes
  return result
}
