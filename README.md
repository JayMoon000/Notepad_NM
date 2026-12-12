# TL Pad

**TL Pad v2.0.0 — by ToolLab (toollab.org)**

Tauri v2 + Rust + CodeMirror 6 기반의 초경량 멀티탭 텍스트·Markdown·코드 에디터입니다.

## 주요 기능
- ToolLab Master CI v2.0 라이트 모드(기본) 및 원클릭 다크 모드 전환 (`Ctrl+Shift+D`, `localStorage` 자동 저장)
- 라이트/다크 모드별 고대비 구문 강조(Syntax Highlighting)
- 멀티탭 편집, 탐색기 드래그 앤 드롭, 싱글 인스턴스 CLI 파일 열기
- 실시간 Markdown 미리보기 분할 (`Ctrl+P`) 및 화면 클립보드 캡처 (`Ctrl+Shift+C`)
- 정규식/대소문자/단어 단위 찾기 및 바꾸기 (`Ctrl+F` / `Ctrl+H`)

## 개발 및 빌드
```bash
npm run dev
npm run tauri build
```
