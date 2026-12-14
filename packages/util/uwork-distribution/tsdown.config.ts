import { defineConfig } from 'tsdown'

export default defineConfig(({ env }) => env?.DSH_BUILD_FACE === 'client' ? [] : [{
  define: {
    __UWORK_NEXT_UPDATE_KEY__: JSON.stringify(process.env.UWORK_NEXT_UPDATE_PUBLIC_KEY ?? ''),
    __UWORK_NEXT_EXPERT_KEY__: JSON.stringify(process.env.UWORK_NEXT_EXPERT_PUBLIC_KEY ?? ''),
  },
  entry: ['lib/types/index.js'], outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: false,
}])
