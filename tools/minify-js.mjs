// Build-time JS asset minification: copies src/main/assets into the output directory,
// running each .js file through Terser (pinned via npx). Sources in the repo stay
// readable; only the generated copies shipped in the APK are minified. If Terser is
// unavailable for a file, the original is copied through with a warning.
import {execFileSync, execSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [inputDir, outputDir] = process.argv.slice(2);
if (!inputDir || !outputDir) {
    console.error('usage: node tools/minify-js.mjs <inputAssetsDir> <outputAssetsDir>');
    process.exit(1);
}

const npx = 'npx';

function walk(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else out.push(full);
    }
    return out;
}

fs.rmSync(outputDir, {recursive: true, force: true});
fs.mkdirSync(outputDir, {recursive: true});

let rawTotal = 0;
let minTotal = 0;
for (const file of walk(inputDir)) {
    const rel = path.relative(inputDir, file);
    const dest = path.join(outputDir, rel);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    if (!file.endsWith('.js')) {
        fs.copyFileSync(file, dest);
        continue;
    }
    const raw = fs.statSync(file).size;
    rawTotal += raw;
    try {
        if (process.platform === 'win32') {
            // Node refuses to spawn .cmd shims without a shell; paths are quoted.
            execSync(`npx --yes terser@5.31.6 "${file}" -c -m --ecma 2020 -o "${dest}"`, {stdio: 'inherit'});
        } else {
            execFileSync(npx, ['--yes', 'terser@5.31.6', file, '-c', '-m', '--ecma', '2020', '-o', dest],
                {stdio: 'inherit'});
        }
        const min = fs.statSync(dest).size;
        minTotal += min;
        console.log(`minified ${rel}: ${raw} -> ${min} bytes`);
    } catch (error) {
        console.warn(`WARNING: terser failed for ${rel} (${error.message}); copying original`);
        fs.copyFileSync(file, dest);
        minTotal += raw;
    }
}
console.log(`JS assets: ${rawTotal} -> ${minTotal} bytes`);
