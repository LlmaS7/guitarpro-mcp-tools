// A fresh checkout has no npm dependencies. Keep imports here to built-ins
// and local modules that can run before npm ci.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {parseArgs} from 'node:util'
import {fileURLToPath} from 'node:url'
import {serverEntry,formatConfig} from './config.mjs'
import {storage,safeDir} from './workspace.mjs'

const usage='npm run setup [-- [--json | --toml] [--workspace <absolute-project-path>]]'
const root=import.meta.dirname
const zh=Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh')
const msg=(en,cn)=>zh?cn:en

export function findPython(override){
  // Resolve a launcher or an activated venv to the interpreter the client can run directly.
  const candidates=override?[[override]]:process.platform==='win32'
    ?[['python'],['py','-3'],['python3']]:[['python3'],['python']]
  for(const [command,...flags] of candidates){
    const probe=spawnSync(command,[...flags,'-I','-B','-c',
      'import json,sys; print(json.dumps([sys.executable,*sys.version_info[:2]]))'],
      {cwd:root,encoding:'utf8',timeout:5000,windowsHide:true})
    if(probe.status!==0) continue
    try{
      const [exe,major,minor]=JSON.parse(probe.stdout)
      if(major===3&&minor>=11&&path.isAbsolute(exe)&&fs.statSync(exe).isFile()) return exe
    }catch{ /* Not a usable Python executable. */ }
  }
  throw Error(msg('Install Python 3.11+ or set GP8_PYTHON to its executable.','请安装 Python 3.11+，或将 GP8_PYTHON 设为解释器的完整路径。'))
}

function installIfMissing(){
  // npm ci replaces node_modules. Never run it over an existing installation.
  if(fs.existsSync(path.join(root,'node_modules'))) return
  const npm=process.env.npm_execpath
  if(!npm) throw Error('Run npm run setup, or install dependencies first with npm ci --ignore-scripts.')
  console.error(msg('Installing locked dependencies…','正在按锁定版本安装依赖…'))
  const result=spawnSync(process.execPath,[npm,'ci','--ignore-scripts','--no-audit','--no-fund'],{
    cwd:root,stdio:['ignore',2,2],windowsHide:true
  })
  if(result.status!==0) throw Error(msg('Check the npm error above, then run npm ci --ignore-scripts and retry.','请先解决上方 npm 报错，运行 npm ci --ignore-scripts 后重试。'))
}

async function setup(){
  const {values}=parseArgs({options:{help:{type:'boolean',short:'h'},json:{type:'boolean'},toml:{type:'boolean'},workspace:{type:'string'}}})
  if(values.help){
    console.log(usage+'\n'+msg('Default: Codex TOML. Use --json for mcpServers. Client settings are never edited.','默认输出 Codex TOML，使用 --json 输出 mcpServers 配置。不会改写客户端设置。'))
    return
  }
  if(values.json&&values.toml) throw Error(usage)
  if(Number(process.versions.node.split('.')[0])<22) throw Error('Node.js 22+ required.')
  const entry=serverEntry()
  if(values.workspace!==undefined){
    if(!values.workspace.trim()) throw Error(usage)
    if(entry.env.GP8_HOME) throw Error('GP8_HOME overrides --workspace. Unset GP8_HOME or omit --workspace.')
    entry.env.GP8_WORKSPACE=values.workspace
  }
  if(entry.env.GP8_HOME||entry.env.GP8_WORKSPACE){
    const {workspace}=storage(entry.env,root)
    let existing=workspace
    while(!fs.existsSync(existing)&&path.dirname(existing)!==existing) existing=path.dirname(existing)
    safeDir(existing)
  }
  entry.env.GP8_PYTHON=findPython(entry.env.GP8_PYTHON)
  installIfMissing()
  const {checkServer}=await import('./test/client.mjs')
  // gp_status creates inbox/ and output/. Keep these out of the user's projects.
  const home=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'gp-setup-'))
  try{
    const {status,count}=await checkServer({entry,home})
    console.error('OK · Guitar Pro MCP '+status.version+' · '+count+' tools · '+status.python+' · Node '+status.node)
    if(!status.desktop.installed) console.error(msg('Optional GP8 desktop not detected. Score editing is available.','未检测到可选的 GP8 桌面程序，读写乐谱仍可用。'))
  }finally{
    // Remove only empty directories created by this check.
    for(const dir of ['inbox','output','']){
      try{fs.rmdirSync(path.join(home,dir))}catch(err){if(err.code!=='ENOENT') console.error(err.message)}
    }
  }
  if(values.json) console.error(msg('Merge just guitarpro into your client’s mcpServers object.','将 guitarpro 条目合并到客户端的 mcpServers 中。'))
  else{
    console.error(msg('Codex configuration file','Codex 配置文件')+' · '+
      path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'config.toml'))
    console.error(msg('Add or replace only [mcp_servers.guitarpro].','复制下方配置，只添加或替换 [mcp_servers.guitarpro]。'))
  }
  console.error(msg('Restart the client and call gp_status to check inbox and output.','重启客户端，调用 gp_status 核对 inbox 和 output。'))
  console.log(formatConfig(entry,!values.json))
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  setup().catch(err=>{
    console.error(msg('Setup failed: ','配置失败，')+err.message)
    if(err.code==='ERR_MODULE_NOT_FOUND') console.error('Run npm ci --ignore-scripts, then retry npm run setup.')
    process.exitCode=1
  })
}
