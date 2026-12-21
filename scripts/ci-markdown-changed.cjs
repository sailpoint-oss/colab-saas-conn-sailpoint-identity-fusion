#!/usr/bin/env node

const { execSync, spawnSync } = require('node:child_process')
const { existsSync } = require('node:fs')

function run(command) {
    return execSync(command, { encoding: 'utf8' }).trim()
}

const baseRef = process.env.GITHUB_BASE_REF || 'main'

try {
    run(`git rev-parse --verify origin/${baseRef}`)
} catch {
    run(`git fetch --no-tags origin ${baseRef}`)
}

const fromBase = run(`git diff --name-only origin/${baseRef}...HEAD`)
let changedDocs = fromBase
    .split('\n')
    .map((file) => file.trim())
    .filter(Boolean)
    .filter((file) => (file === 'README.md' || /^docs\/.*\.md$/.test(file)) && existsSync(file))

if (!changedDocs.length) {
    changedDocs = run('git diff --name-only')
        .split('\n')
        .map((file) => file.trim())
        .filter(Boolean)
        .filter((file) => (file === 'README.md' || /^docs\/.*\.md$/.test(file)) && existsSync(file))
}

if (!changedDocs.length) {
    console.log('No changed markdown files to lint.')
    process.exit(0)
}

console.log('Linting changed markdown files:')
for (const file of changedDocs) {
    console.log(`- ${file}`)
}

const markdownlint = spawnSync('npx', ['markdownlint', ...changedDocs], { stdio: 'inherit' })
process.exit(markdownlint.status ?? 1)
