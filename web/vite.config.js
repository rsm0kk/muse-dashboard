import { defineConfig } from 'vite';

// 상대 경로로 묶어 GitHub Pages 하위 경로에서도 그대로 동작하게 한다.
export default defineConfig({ base: './', build: { target: 'es2022' } });
