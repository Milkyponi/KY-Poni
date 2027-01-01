import {defineConfig, transformWithOxc} from 'vite'
import {readFile} from 'node:fs/promises'

// These remain classic scripts because the original UI has inline handlers
// and theme plugins that share the global Studio namespace.
const scripts = [
  'stream_check','live_ui','dashboard','integration_ui','profiles_ui','audio_ui',
  'appearance_ui','appearance','personalization','overlay_settings','overlay_transitions',
  'overlay','sounds'
]
export default defineConfig({
  publicDir:'src/public',
  plugins:[{
    name:'studio-classic',
    async generateBundle(){
      for (const font of ['plus-jakarta-sans','jetbrains-mono']) {
        const dir = 'node_modules/@fontsource-variable/' + font
        this.emitFile({type:'asset',fileName:'assets/'+font+'.woff2',
          source:await readFile(dir+'/files/'+font+'-latin-wght-normal.woff2')})
        this.emitFile({type:'asset',fileName:'assets/'+font+'-LICENSE.txt',
          source:await readFile(dir+'/LICENSE')})
      }
      for (const name of scripts) {
        const entry = 'studio/' + name + '.ts'
        const source = await readFile(entry,'utf8')
        const {code} = await transformWithOxc(source, entry, {target:'es2021'})
        this.emitFile({type:'asset',fileName:name+'.js',source:code})
      }
    }
  }],
  build:{outDir:'dist/studio',target:'es2021',lib:{entry:'studio/desktop.ts',name:'Studio',formats:['iife'],fileName:()=> 'desktop.js'}}
})
