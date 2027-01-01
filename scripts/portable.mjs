import {copyFileSync,existsSync,mkdirSync,readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'

const {version}=JSON.parse(readFileSync('package.json','utf8'))
const bin=resolve(process.argv[2] || 'target/release')
const out=resolve('dist','qa-'+version)
mkdirSync(out,{recursive:true})
const output=join(out,'KY-Poni-'+version+'.exe')
const exe=join(bin,'ky-poni.exe')
if (existsSync(join(bin,'WebView2Loader.dll'))) {
  // The GNU build needs the matching WebView2 loader alongside the binary.
  const prefix=process.platform==='win32'?'/D':'-D'
  execFileSync(process.env.MAKENSIS || 'makensis', [
    prefix+'BINDIR='+bin,prefix+'OUTPUT='+output,'scripts/portable.nsi'
  ],{stdio:'inherit'})
} else {
  copyFileSync(exe,output)
}
