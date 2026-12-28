import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
const root=path.resolve(import.meta.dirname,'..')
const env={...process.env,GP8_HOME:path.join(root,'test data'),GP8_CLOSE_EXPORT_FOLDER:'0',UNRELATED_KEY:'do-not-include'}
function config(...args){
  return execFileSync(process.execPath,[path.join(root,'config.mjs'),...args],{env,encoding:'utf8'})
}
test('client JSON uses absolute paths and selected variables',()=>{
  const json=config()
  const entry=JSON.parse(json).mcpServers.guitarpro
  assert.equal(entry.command,process.execPath)
  assert.deepEqual(entry.args,[path.join(root,'server.mjs')])
  assert.equal(entry.env.GP8_HOME,env.GP8_HOME)
  assert.equal(entry.env.GP8_CLOSE_EXPORT_FOLDER,'0')
  assert.ok(!json.includes('do-not-include'))
})
test('TOML matches JSON including paths with spaces',()=>{
  const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
  const parsed=execFileSync(python,['-I','-c','import sys,json,tomllib; print(json.dumps(tomllib.load(sys.stdin.buffer)))'],{input:config('--toml'),encoding:'utf8'})
  assert.deepEqual(JSON.parse(parsed).mcp_servers,JSON.parse(config()).mcpServers)
})

function setup(args,settings={}){
  const env={...process.env}
  for(const key of Object.keys(env)) if(key.startsWith('GP8_')&&key!=='GP8_PYTHON') delete env[key]
  return spawnSync(process.execPath,[path.join(root,'setup.mjs'),...args],{
    env:{...env,...settings},encoding:'utf8',timeout:60000,windowsHide:true
  })
}

test('setup checks both formats, pins Python and leaves the selected project and Codex config alone',t=>{
  const home=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'gp setup 乐谱 '))
  const configPath=path.join(home,'config.toml')
  const original='[mcp_servers.other]\ncommand = "keep"\n'
  fs.writeFileSync(configPath,original)
  t.after(()=>{
    fs.unlinkSync(configPath)
    fs.rmdirSync(home)
  })
  const settings={CODEX_HOME:home,GP8_CLOSE_EXPORT_FOLDER:'0',SECRET_FOR_TEST:'never-print'}
  const json=setup(['--json','--workspace',home],settings)
  assert.equal(json.status,0,json.stderr)
  assert.match(json.stderr,/OK .*32 tools/)
  const entry=JSON.parse(json.stdout).mcpServers.guitarpro
  assert.equal(entry.command,process.execPath)
  assert.deepEqual(entry.args,[path.join(root,'server.mjs')])
  assert.equal(entry.env.GP8_WORKSPACE,home)
  assert.equal(entry.env.GP8_CLOSE_EXPORT_FOLDER,'0')
  assert.ok(path.isAbsolute(entry.env.GP8_PYTHON))
  assert.ok(!json.stdout.includes('never-print'))
  const toml=setup([],{...settings,GP8_PYTHON:entry.env.GP8_PYTHON,GP8_WORKSPACE:home})
  assert.equal(toml.status,0,toml.stderr)
  assert.ok(toml.stderr.includes(configPath))
  const parsed=execFileSync(entry.env.GP8_PYTHON,['-I','-c','import sys,json,tomllib; print(json.dumps(tomllib.load(sys.stdin.buffer)))'],{input:toml.stdout,encoding:'utf8'})
  assert.deepEqual(JSON.parse(parsed).mcp_servers.guitarpro,entry)
  assert.deepEqual(fs.readdirSync(home),['config.toml'])
  assert.equal(fs.readFileSync(configPath,'utf8'),original)
})

test('invalid setup options, paths or Python never emit a usable-looking config',()=>{
  for(const [args,settings,message] of [
    [['--json','--toml'],{},/npm run setup/],
    [['--workspace','relative'],{},/absolute/],
    [['--workspace',root],{},/outside/],
    [['--workspace',os.tmpdir()],{GP8_HOME:os.tmpdir()},/GP8_HOME/],
    [[],{GP8_PYTHON:path.join(root,'nonexistent-python')},/GP8_PYTHON/]
  ]){
    const result=setup(args,settings)
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
    assert.match(result.stderr,message)
  }
})
