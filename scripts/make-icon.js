// Turns build/icon.svg into the PNG icons the Windows build and the tray use.
const fs = require('fs');
const sharp = require('sharp');

fs.mkdirSync('assets', { recursive: true });
const svg = fs.readFileSync('build/icon.svg');
Promise.all([
  sharp(svg, { density: 600 }).resize(512, 512).png().toFile('build/icon.png'),
  sharp(svg, { density: 600 }).resize(256, 256).png().toFile('assets/icon.png'),
]).then(() => console.log('Icons ready'));
