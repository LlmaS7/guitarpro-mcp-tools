// All host paths come from trusted process settings or the MCP client's roots.
// A tool argument can select a file by basename, never a directory.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {fileURLToPath} from 'node:url'

const install=import.meta.dirname
export const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export function inside(root,file){
  const rel=path.relative(root,file)
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)
}
function local(p){
  if(!path.isAbsolute(p)||/^(?:\\\\|\/\/)/.test(p)||p.includes('\0')) throw Error('Expected an absolute local project path')
  return path.resolve(p)
}
export function pickRoot(roots){
  const paths=new Set()
  for(const {uri} of roots){
    try{
      const u=new URL(uri)
      if(u.protocol!=='file:'||u.host||u.search||u.hash) continue
      const p=local(fileURLToPath(u))
      if(p===path.parse(p).root||inside(install,p)||!fs.statSync(p).isDirectory()) continue
      paths.add(p)
    }catch{ /* not a working folder */ }
  }
  // Do not silently select a sibling project in a multi-root client.
  const main=[...paths].filter(p=>![...paths].some(q=>q!==p&&inside(q,p)))
  return main.length===1?main[0]:undefined
}

function fallback(){
  const file=path.join(install,'workspace.local.json')
  if(!fs.existsSync(file)) return
  const settings=JSON.parse(fs.readFileSync(file,'utf8'))
  return local(settings.workspace)
}

export function storage(env=process.env,cwd=process.cwd()){
  let workspace,origin
  if(env.GP8_HOME){
    const base=local(env.GP8_HOME)
    if(inside(install,base)) throw Error('GP8_HOME must be outside the MCP installation. Set GP8_WORKSPACE to your project.')
    return {base,workspace:base,origin:'GP8_HOME'}
  }
  if(env.GP8_WORKSPACE){
    workspace=local(env.GP8_WORKSPACE)
    origin='GP8_WORKSPACE'
  }else if(env.GP8_CLIENT_ROOT){
    workspace=local(env.GP8_CLIENT_ROOT)
    origin='mcp-root'
  }else if(!inside(install,cwd)&&cwd!==path.parse(cwd).root){
    workspace=local(cwd)
    origin='cwd'
  }else{
    workspace=fallback()
    origin=workspace?'local-config':'user-workspace'
    workspace??=path.join(os.homedir(),'GuitarPro-Workspace')
  }
  if(inside(install,workspace)||workspace===path.parse(workspace).root)
    throw Error('Select a project outside the MCP install folder')
  return {base:path.join(workspace,'.tmp','guitarpro-mcp'),workspace,origin}
}

// Check every existing ancestor before creating anything. Keep the original
// spelling in the public API (Windows may provide an 8.3 path for TEMP).
export function safeDir(dir,create=false){
  const parts=[]
  for(let p=local(dir);;p=path.dirname(p)){
    parts.unshift(p)
    if(p===path.dirname(p)) break
  }
  for(const p of parts){
    if(create&&!fs.existsSync(p)){
      try{fs.mkdirSync(p,{mode:0o700})}catch(e){if(e.code!=='EEXIST') throw e}
    }
    const st=fs.lstatSync(p)
    if(st.isSymbolicLink()||!st.isDirectory()) throw Error('Unsafe workspace directory: '+p)
    if(inside(fs.realpathSync.native(install),fs.realpathSync.native(p))) throw Error('Data path inside the MCP installation')
  }
  return dir
}

export function ordinary(file,max=Infinity){
  const st=fs.lstatSync(file)
  if(!st.isFile()||st.nlink!==1||st.size>max) throw Error('Expected a regular single-link file up to '+max/1024**2+' MiB')
  return st
}

export function confined(root,name){
  if(!name||path.basename(name)!==name||/[:\\/\x00-\x1f]|[. ]$/.test(name)||
    /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)) throw Error('Use a filename only')
  const file=path.join(root,name)
  ordinary(file)
  if(!inside(fs.realpathSync.native(root),fs.realpathSync.native(file))) throw Error('File outside allowed directory')
  return file
}
