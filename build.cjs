const { copyFileSync, mkdirSync, readdirSync } = require('node:fs')
const { join } = require('node:path')

const assets = ['index.html', 'style.css', 'parking.js', 'live.js', 'app.js']
const output = join(__dirname, 'dist')
mkdirSync(output, { recursive: true })
for (const entry of readdirSync(output, { withFileTypes: true })) {
  if (!entry.isFile() || !assets.includes(entry.name)) {
    throw new Error('dist 폴더에 배포 목록 밖의 항목이 있습니다.')
  }
}
for (const asset of assets) copyFileSync(join(__dirname, asset), join(output, asset))
