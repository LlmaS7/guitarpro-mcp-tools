import test from 'node:test'
import {execFileSync} from 'node:child_process'
import path from 'node:path'

test('GPIF byte preservation, mix and header validation',()=>{
  const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
  execFileSync(python,['-I','-B',path.join(import.meta.dirname,'gpif_checks.py')],{windowsHide:true,stdio:'pipe'})
})
