# Paimon Design Assistant

Paimon Design Assistant is a modern, AI-powered image editing and manipulation toolkit built with React, Vite, and Capacitor. It offers a suite of advanced tools including a Magic Eraser (background removal), Image Upscaler, Format Converter, and SVG Vectorizer, all wrapped in a sleek, mobile-friendly interface.

## Features

- **Magic Eraser**: Automatically remove backgrounds using AI and refine the edges with intuitive erase/restore brushes.
- **Upscaler**: Enhance image resolution with crisp edges.
- **Format Converter**: Seamlessly convert images between WebP, PNG, JPEG, and SVG.
- **Vectorizer**: Convert raster images into scalable SVGs with detailed color quantization options.
- **Modern UI/UX**: Enjoy a brutalist-inspired, premium interface that adapts flawlessly across devices.

## Downloads

You can download the compiled applications directly from the **[Releases](https://github.com/ineditodigital-sudo/PAIMON-DESIGN-ASSISTAN/releases)** page on this repository.

- **Android App**: Download the latest `.apk` file for Android devices.
- **Desktop App**: Download the latest `.exe` installer for Windows.

## Development

This project uses modern web technologies:
- React + Vite
- Capacitor (for Android mobile build)
- Electron (for Windows desktop build)

### Quick Start

```bash
# Install dependencies
npm install

# Run web dev server
npm run dev

# Build for web
npm run build

# Build Android (ensure Android Studio is installed)
npx cap sync android
```
