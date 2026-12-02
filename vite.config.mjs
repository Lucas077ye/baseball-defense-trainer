import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 项目说明：
// 1. 使用 .mjs 配置，避免 Vite 在加载 .ts 配置时调用 esbuild（esbuild 通过命名管道与其二进制通信，
//    在某些受限环境 / 沙箱中无法运行）。
// 2. 源码的 TS/TSX 转译交给 @vitejs/plugin-react（内部使用 Babel，纯 JS，不 spawn 子进程）。
// 3. 关闭 esbuild 压缩与 CSS 压缩，进一步确保 build 不依赖 esbuild 二进制。
//    在普通开发机上如需更小体积，可删除 build.minify / build.cssMinify 两项（恢复默认 esbuild 压缩）。
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    minify: false,
    cssMinify: false,
  },
})
