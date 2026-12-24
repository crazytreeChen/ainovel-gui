import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { readFileSync } from 'fs'

const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'))
const productionScriptPolicy = "script-src 'self' blob:"
const developmentScriptPolicy = "script-src 'self' 'unsafe-inline' blob:"

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'electron-dev-csp',
      apply: 'serve',
      transformIndexHtml(html) {
        // React Refresh 通过内联 module script 初始化；只在本机开发服务中放行。
        return html.replace(productionScriptPolicy, developmentScriptPolicy)
      },
    },
  ],
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    // 失败的 tsc 进程曾在 src/ 下留下同名 CommonJS .js 产物。
    // 开发时始终优先源码，避免陈旧 JS 挡住相邻的 .ts/.tsx。
    extensions: ['.ts', '.tsx', '.mts', '.mjs', '.js', '.jsx', '.json'],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 500,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/react-dom')) return 'vendor-react'
          if (id.includes('node_modules/react')) return 'vendor-react'
          if (id.includes('node_modules/react-router-dom')) return 'vendor-router'
          if (id.includes('node_modules/zustand')) return 'vendor-state'
          if (id.includes('node_modules/lucide-react')) return 'vendor-icons'
        },
      },
    },
  },
})
