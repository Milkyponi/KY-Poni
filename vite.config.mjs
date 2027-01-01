import {defineConfig} from 'vite'
export default defineConfig({
  publicDir:false,
  build:{target:'es2021',lib:{entry:'studio/desktop.ts',name:'Studio',formats:['iife'],fileName:()=> 'desktop.js'}}
})
