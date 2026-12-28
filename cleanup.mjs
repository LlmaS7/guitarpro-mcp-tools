// Only temporary, verified audition excerpts expire. Full score renders,
// source material and recovery jobs have separate lifecycles.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {safeDir,ordinary,uuidPattern} from './workspace.mjs'
import {hash} from './jobs.mjs'
import {analyzeWav} from './wav.mjs'

export const policy={excerptHours:24,excerptMiB:256,minimumMinutes:15}
const marker='gp-audition-1'
const pointer=/^\.gp-render-([a-f0-9]{64})\.json$/
const retired=/^\.gp-retired-([a-f0-9-]{36})\.json$/
const ranges=/^\.gp-ranges-[a-f0-9]{64}\.json$/
const digest=/^[0-9a-f]{64}$/
const nowStat=file=>{
  const s=fs.lstatSync(file,{bigint:true})
  if(!s.isFile()||s.nlink!==1n) throw Error('Unexpected link')
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/')
}
function check(value){
  if(!value) throw Error('Skip unverified cache entry')
}
export function markExcerpt(dest){
  return {temporary:marker,createdMs:Date.now(),identity:nowStat(dest)}
}
function readPointer(file,match){
  ordinary(file,8192)
  const stamp=nowStat(file)
  const record=JSON.parse(fs.readFileSync(file,'utf8'))
  check(record&&typeof record.file==='string'&&digest.test(record.key)&&digest.test(record.sha256)&&
    uuidPattern.test(record.file.slice(0,36))&&['gp8','preview','listen'].includes(record.mode)&&
    record.file.slice(36)==='.'+record.mode+'.wav'&&
    (!match||record.key===match[1]))
  return {file,stamp,record}
}
function eligible(record){
  return record.temporary===marker&&record.scoreSha256===undefined&&typeof record.batched==='boolean'&&
    Number.isSafeInteger(record.createdMs)&&record.createdMs>0&&typeof record.identity==='string'&&
    Number.isSafeInteger(record.durationMs)&&(record.mode==='listen'
      ? record.durationMs>0&&record.durationMs<=21000 : record.durationMs>=50&&record.durationMs<=10000)
}
// On refresh, preserve the previous caller's file until the grace period
// expires. Never assume that an arbitrary file named *.wav is disposable.
export function retirePrevious(dest){
  try{
    const match=pointer.exec(path.basename(dest))
    if(!match) return
    const {record}=readPointer(dest,match)
    if(!eligible(record)) return
    const receipt=path.join(path.dirname(dest),'.gp-retired-'+record.file.slice(0,36)+'.json')
    fs.writeFileSync(receipt,JSON.stringify(record),{flag:'wx',mode:0o600})
  }catch{ /* no matching entry, or retention cannot be proven */ }
}
function pruneRanges(dir,names,removed){
  if(!removed.size) return
  for(const name of names.filter(n=>ranges.test(n))){
    const file=path.join(dir,name)
    let temp
    try{
      ordinary(file,32768)
      const stamp=nowStat(file)
      const rows=JSON.parse(fs.readFileSync(file,'utf8'))
      if(!Array.isArray(rows)||rows.length>64||rows.some(x=>!x||!digest.test(x.key)||
        ![x.from,x.to,x.start,x.end].every(Number.isSafeInteger)||
        Object.keys(x).some(k=>!['key','from','to','start','end'].includes(k)))) continue
      const keep=rows.filter(row=>!removed.has(row.key))
      if(keep.length===rows.length) continue
      if(keep.length){
        const next=path.join(dir,randomUUID()+'.tmp')
        fs.writeFileSync(next,JSON.stringify(keep),{flag:'wx'})
        temp=next
      }
      check(stamp===nowStat(file))
      if(temp) fs.renameSync(temp,file)
      else fs.unlinkSync(file)
    }catch{ /* hints are optional */ }
    finally{if(temp) try{fs.unlinkSync(temp)}catch{}}
  }
}
export function sweep(dir,now=Date.now()){
  const summary={clips:0,bytes:0}
  try{
    safeDir(dir)
    const entries=[],owners=new Map(),names=fs.readdirSync(dir)
    let total=0
    for(const name of names){
      const match=pointer.exec(name),old=retired.exec(name)
      if(!match&&!old) continue
      const entry=readPointer(path.join(dir,name),match)
      const {record:r}=entry
      if(old) check(old[1]===r.file.slice(0,36))
      owners.set(r.file,1+(owners.get(r.file)||0))
      if(!eligible(r)) continue
      const wav=path.join(dir,r.file)
      if(!fs.existsSync(wav)) continue
      const {size}=ordinary(wav,r.mode==='listen'?8*1024**2+44:2205044)
      if(nowStat(wav)!==r.identity) continue
      entries.push({...entry,wav,size,old:!!old})
      total+=size
    }
    entries.sort((a,b)=>a.record.createdMs-b.record.createdMs)
    const removed=new Set()
    for(const {file,stamp,record:r,wav,size,old} of entries){
      const age=now-r.createdMs
      if(age<policy.minimumMinutes*60000||owners.get(r.file)!==1) continue
      if(!old&&age<policy.excerptHours*3600000&&total<=policy.excerptMiB*1024**2) continue
      try{
        const bytes=fs.readFileSync(wav)
        check(hash(bytes)===r.sha256&&Math.abs(analyzeWav(bytes,{durationMs:1}).totalMs-r.durationMs)<=15)
        safeDir(dir)
        check(stamp===nowStat(file)&&r.identity===nowStat(wav))
        fs.unlinkSync(wav)
        if(stamp===nowStat(file)) fs.unlinkSync(file)
        if(!old) removed.add(r.key)
        total-=size
        summary.bytes+=size
        summary.clips++
      }catch{ /* changed, incomplete, in use, or no longer owned */ }
    }
    pruneRanges(dir,names,removed)
  }catch{ /* inconclusive directory snapshot. Leave the files alone. */ }
  return summary
}
