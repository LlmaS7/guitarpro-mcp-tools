import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import path from 'node:path'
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
