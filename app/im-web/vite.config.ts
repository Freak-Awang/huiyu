/**
 * Vite 构建配置文件
 *
 * 企业IM桌面版（Electron + Vue3）的前端构建配置。
 * 使用 @vitejs/plugin-vue 编译 SFC，base 设为 './' 以支持 Electron file:// 协议加载。
 */
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' https: http: wss: ws:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

function injectProductionCsp(): Plugin {
  return {
    name: 'inject-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`,
      )
    },
  }
}

export default defineConfig({
  // 使用相对路径，确保 Electron 打包后 file:// 协议能正确加载资源
  base: './',
  plugins: [vue(), injectProductionCsp()],
})
