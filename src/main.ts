import { basicSetup, EditorView } from "codemirror";
import { EditorState, Compartment } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { indentWithTab, undo, redo } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { marked } from "marked";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import {
  search,
  SearchQuery,
  setSearchQuery,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
} from "@codemirror/search";

// 언어 지원 팩
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import { xml } from "@codemirror/lang-xml";

// ----------------------------------------------------
// 1. 상태 및 제어 플래그
// ----------------------------------------------------
interface EditorTab {
  id: string;
  name: string;
  path: string | null;
  content: string;
  isDirty: boolean;
}

let tabs: EditorTab[] = [];
let activeTabId: string = "";
let isMarkdownPreview = false;
let isWordWrap = true;
let isSwitchingTab = false; // 탭 교체 중 dirty 오감지 방지 플래그

// 검색 옵션 상태
let isCaseSensitive = false;
let isWholeWord = false;
let isRegexp = false;

const languageCompartment = new Compartment();
const wrapCompartment = new Compartment();

// DOM 참조
const tabStrip = document.getElementById("tab-strip")!;
const btnNewTab = document.getElementById("btn-new-tab")!;
const btnOpenFile = document.getElementById("btn-open-file")!;
const btnSaveFile = document.getElementById("btn-save-file")!;
const btnToggleMd = document.getElementById("btn-toggle-md")!;
const btnToggleWrap = document.getElementById("btn-toggle-wrap")!;

const editorContainer = document.getElementById("editor-container")!;
const previewContainer = document.getElementById("preview-container")!;

const statusPos = document.getElementById("status-pos")!;
const statusLength = document.getElementById("status-length")!;
const statusMode = document.getElementById("status-mode")!;
const statusEncoding = document.getElementById("status-encoding")!;

const searchBox = document.getElementById("search-box")!;
const replaceRow = document.getElementById("replace-row")!;
const findInput = document.getElementById("find-input") as HTMLInputElement;
const replaceInput = document.getElementById("replace-input") as HTMLInputElement;
const findCount = document.getElementById("find-count")!;
const btnFindPrev = document.getElementById("btn-find-prev")!;
const btnFindNext = document.getElementById("btn-find-next")!;
const btnSearchClose = document.getElementById("btn-search-close")!;
const btnCaseMatch = document.getElementById("btn-case-match")!;
const btnWordMatch = document.getElementById("btn-word-match")!;
const btnRegexMatch = document.getElementById("btn-regex-match")!;
const btnReplaceOne = document.getElementById("btn-replace-one")!;
const btnReplaceAll = document.getElementById("btn-replace-all")!;

const customModal = document.getElementById("custom-modal")!;
const modalTitle = document.getElementById("modal-title")!;
const modalBody = document.getElementById("modal-body")!;
const modalCloseBtn = document.getElementById("modal-close-btn")!;

function showNotice(title: string, message: string) {
  modalTitle.innerText = title;
  modalBody.innerText = message;
  customModal.classList.remove("hidden");
}

modalCloseBtn.addEventListener("click", () => {
  customModal.classList.add("hidden");
  editorView.focus();
});

// 줄바꿈 정규화 (\r\n -> \n)
function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

// ----------------------------------------------------
// 2. 가독성 최우선 딥 다크 테마 & 고대비 하이라이트
// ----------------------------------------------------
const customDarkTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "transparent",
      color: "#f8fafc",
      fontSize: "14px",
      fontFamily: '"Consolas", "Cascadia Code", "Fira Code", monospace',
    },
    ".cm-content": {
      caretColor: "#38bdf8",
      padding: "10px 0",
    },
    "&.cm-focused .cm-cursor": {
      borderLeftColor: "#38bdf8",
      borderLeftWidth: "2px",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(56, 189, 248, 0.25) !important",
    },
    ".cm-gutters": {
      backgroundColor: "#0b0f19",
      color: "#64748b",
      borderRight: "1px solid #1e293b",
      paddingRight: "8px",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(255, 255, 255, 0.04)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(56, 189, 248, 0.15)",
      color: "#38bdf8",
      fontWeight: "bold",
    },
  },
  { dark: true }
);

const highContrastHighlight = HighlightStyle.define([
  { tag: [t.propertyName, t.attributeName, t.definition(t.name)], color: "#38bdf8" },
  { tag: [t.string, t.special(t.string)], color: "#4ade80" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#fb923c", fontWeight: "600" },
  { tag: [t.keyword, t.operator, t.modifier], color: "#c084fc", fontWeight: "600" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#94a3b8", fontStyle: "italic" },
  { tag: [t.punctuation, t.bracket], color: "#cbd5e1" },
  { tag: [t.heading, t.heading1, t.heading2], color: "#f8fafc", fontWeight: "bold" },
]);

// ----------------------------------------------------
// 3. 확장자별 문법 강조
// ----------------------------------------------------
function getLanguageSupport(filename: string) {
  const ext = filename.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "md":
    case "markdown":
      return markdown();
    case "py":
      return python();
    case "json":
      return json();
    case "html":
    case "htm":
      return html();
    case "js":
    case "jsx":
      return javascript({ jsx: true });
    case "ts":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ jsx: true, typescript: true });
    case "rs":
      return rust();
    case "yaml":
    case "yml":
      return yaml();
    case "xml":
      return xml();
    default:
      return [];
  }
}

function getLanguageLabel(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "md":
    case "markdown":
      return "Markdown";
    case "py":
      return "Python";
    case "json":
      return "JSON";
    case "html":
    case "htm":
      return "HTML";
    case "js":
    case "jsx":
      return "JavaScript";
    case "ts":
      return "TypeScript";
    case "tsx":
      return "TypeScript React";
    case "rs":
      return "Rust";
    case "yaml":
    case "yml":
      return "YAML";
    case "xml":
      return "XML";
    case "css":
      return "CSS";
    default:
      return "Plain Text";
  }
}

// ----------------------------------------------------
// 3-1. 자동 줄바꿈 시 원래 줄의 들여쓰기(Indent) 폭 자동 계산 익스텐션
// ----------------------------------------------------
import { ViewPlugin, ViewUpdate } from "@codemirror/view";

const indentedLineWrap = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      this.applyIndents(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.geometryChanged || update.viewportChanged) {
        this.applyIndents(update.view);
      }
    }
    applyIndents(view: EditorView) {
      // 렌더링된 각 줄의 앞쪽 공백(스페이스/탭)을 측정하여 감싸진 줄 들여쓰기 동적 적용
      const lines = view.dom.querySelectorAll<HTMLElement>(".cm-line");
      lines.forEach((line) => {
        const text = line.textContent || "";
        const match = text.match(/^[ \t]+/);
        if (match) {
          const spaces = match[0].replace(/\t/g, "  ").length; // 탭은 공백 2칸 환산
          if (spaces > 0) {
            const indentPx = spaces * 8.4; // 14px 모노스페이스 1글자 폭 기준
            line.style.textIndent = `-${indentPx}px`;
            line.style.paddingLeft = `${indentPx + 4}px`;
            return;
          }
        }
        line.style.textIndent = "";
        line.style.paddingLeft = "4px";
      });
    }
  }
);

// ----------------------------------------------------
// 4. CodeMirror 초기화
// ----------------------------------------------------
const editorView = new EditorView({
  state: EditorState.create({
    doc: "",
    extensions: [
      basicSetup,
      search({ top: false }),
      customDarkTheme,
      syntaxHighlighting(highContrastHighlight),
      indentedLineWrap, // <-- 여기에 추가!
      keymap.of([indentWithTab]),
      wrapCompartment.of(EditorView.lineWrapping),
      languageCompartment.of([]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !isSwitchingTab) {
          handleDocumentChange();
        }
        if (update.selectionSet || update.docChanged) {
          updateStatusBar();
        }
      }),
    ],
  }),
  parent: editorContainer,
});

// ----------------------------------------------------
// 5. 라인 넘버 클릭 & 드래그 선택
// ----------------------------------------------------
editorContainer.addEventListener("mousedown", (e: MouseEvent) => {
  const target = (e.target as HTMLElement).closest(".cm-gutterElement");
  const gutters = editorContainer.querySelector(".cm-lineNumbers");
  if (!target || !gutters || !gutters.contains(target)) return;

  e.preventDefault();
  const rect = target.getBoundingClientRect();
  const startPos = editorView.posAtCoords({ x: rect.right + 15, y: rect.top + rect.height / 2 });
  if (startPos === null) return;

  const startLine = editorView.state.doc.lineAt(startPos);

  const selectLineSpan = (currentLine: typeof startLine) => {
    const from = Math.min(startLine.from, currentLine.from);
    let to = Math.max(startLine.to, currentLine.to);
    if (to < editorView.state.doc.length) to += 1;

    editorView.dispatch({
      selection: { anchor: from, head: to },
      userEvent: "select.line",
      scrollIntoView: true,
    });
  };

  selectLineSpan(startLine);

  const onMouseMove = (moveEvent: MouseEvent) => {
    const editorRect = editorContainer.getBoundingClientRect();
    const curPos = editorView.posAtCoords({
      x: editorRect.left + 80,
      y: moveEvent.clientY,
    });
    if (curPos !== null) {
      const curLine = editorView.state.doc.lineAt(curPos);
      selectLineSpan(curLine);
    }
  };

  const onMouseUp = () => {
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
  };

  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
});

// ----------------------------------------------------
// 6. 탭 시스템
// ----------------------------------------------------
function createNewTab(name = "제목 없음.txt", content = "", path: string | null = null): EditorTab {
  const cleanContent = normalizeText(content);
  const newTab: EditorTab = {
    id: `tab-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    name,
    path,
    content: cleanContent,
    isDirty: false,
  };
  tabs.push(newTab);
  renderTabs();
  switchTab(newTab.id);
  return newTab;
}

function renderTabs() {
  const existingTabDoms = tabStrip.querySelectorAll(".tab-item");
  existingTabDoms.forEach((el) => el.remove());

  tabs.forEach((tab) => {
    const tabEl = document.createElement("div");
    tabEl.className = `tab-item ${tab.id === activeTabId ? "active" : ""}`;
    tabEl.dataset.id = tab.id;

    const titleSpan = document.createElement("span");
    titleSpan.innerText = `${tab.name}${tab.isDirty ? " *" : ""}`;
    tabEl.appendChild(titleSpan);

    const closeSpan = document.createElement("span");
    closeSpan.className = "tab-close";
    closeSpan.innerHTML = "&times;";
    closeSpan.onclick = (e) => {
      e.stopPropagation();
      closeTab(tab.id);
    };
    tabEl.appendChild(closeSpan);

    tabEl.onclick = () => switchTab(tab.id);

    tabEl.onauxclick = (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(tab.id);
      }
    };

    tabStrip.insertBefore(tabEl, btnNewTab);
  });
}

function switchTab(tabId: string) {
  const targetTab = tabs.find((t) => t.id === tabId);
  if (!targetTab) return;

  // 현재 활성 탭 본문 보존
  const currentActive = tabs.find((t) => t.id === activeTabId);
  if (currentActive) {
    currentActive.content = normalizeText(editorView.state.doc.toString());
  }

  activeTabId = tabId;
  isSwitchingTab = true;

  editorView.dispatch({
    changes: { from: 0, to: editorView.state.doc.length, insert: targetTab.content },
    effects: languageCompartment.reconfigure(getLanguageSupport(targetTab.name)),
  });

  isSwitchingTab = false;

  renderTabs();
  updateStatusBar();

  if (isMarkdownPreview) {
    updateMarkdownPreview();
  }
}

function closeTab(tabId: string) {
  const targetIdx = tabs.findIndex((t) => t.id === tabId);
  if (targetIdx === -1) return;

  const targetTab = tabs[targetIdx];
  if (targetTab.isDirty) {
    const ok = confirm(`'${targetTab.name}' 파일의 변경사항이 저장되지 않았습니다. 닫으시겠습니까?`);
    if (!ok) return;
  }

  tabs.splice(targetIdx, 1);

  if (tabs.length === 0) {
    createNewTab();
    return;
  }

  if (activeTabId === tabId) {
    const nextIdx = Math.max(0, targetIdx - 1);
    switchTab(tabs[nextIdx].id);
  } else {
    renderTabs();
  }
}

function handleDocumentChange() {
  const currentActive = tabs.find((t) => t.id === activeTabId);
  if (!currentActive) return;

  const currentDoc = normalizeText(editorView.state.doc.toString());
  const isChanged = currentDoc !== currentActive.content;

  if (currentActive.isDirty !== isChanged) {
    currentActive.isDirty = isChanged;
    renderTabs();
  }

  if (isMarkdownPreview) {
    updateMarkdownPreview();
  }
}

// ----------------------------------------------------
// 7. 마크다운 분할 & 줄바꿈 토글
// ----------------------------------------------------
async function updateMarkdownPreview() {
  const markdownText = editorView.state.doc.toString();
  const htmlResult = await marked.parse(markdownText);
  previewContainer.innerHTML = htmlResult;
}

function toggleMarkdownPreview() {
  isMarkdownPreview = !isMarkdownPreview;
  btnToggleMd.classList.toggle("active", isMarkdownPreview);
  previewContainer.classList.toggle("hidden", !isMarkdownPreview);
  if (isMarkdownPreview) updateMarkdownPreview();
}

function toggleWordWrap() {
  isWordWrap = !isWordWrap;
  btnToggleWrap.classList.toggle("active", isWordWrap);
  const wrapCheck = document.querySelector("#m-toggle-wrap .check-mark") as HTMLElement;
  if (wrapCheck) wrapCheck.style.display = isWordWrap ? "inline" : "none";

  editorView.dispatch({
    effects: wrapCompartment.reconfigure(isWordWrap ? EditorView.lineWrapping : []),
  });
}

btnToggleMd.addEventListener("click", toggleMarkdownPreview);
btnToggleWrap.addEventListener("click", toggleWordWrap);

// ----------------------------------------------------
// 8. 찾기 & 바꾸기 플로팅 바
// ----------------------------------------------------
function openSearch(showReplace = false) {
  searchBox.classList.remove("hidden");
  replaceRow.classList.toggle("hidden", !showReplace);

  const selection = editorView.state.sliceDoc(
    editorView.state.selection.main.from,
    editorView.state.selection.main.to
  );
  if (selection && !selection.includes("\n")) {
    findInput.value = selection;
  }

  if (showReplace && findInput.value) {
    replaceInput.focus();
    replaceInput.select();
  } else {
    findInput.focus();
    findInput.select();
  }

  applySearchQuery();
}

function closeSearch() {
  searchBox.classList.add("hidden");
  editorView.focus();
}

function applySearchQuery() {
  const text = findInput.value;
  if (!text) {
    findCount.innerText = "0/0";
    return;
  }

  try {
    const query = new SearchQuery({
      search: text,
      caseSensitive: isCaseSensitive,
      literal: !isRegexp,
      regexp: isRegexp,
      wholeWord: isWholeWord,
      replace: replaceInput.value,
    });

    editorView.dispatch({ effects: setSearchQuery.of(query) });

    const doc = editorView.state.doc.toString();
    const flags = isCaseSensitive ? "g" : "gi";
    let pattern = isRegexp ? text : text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (isWholeWord) pattern = `\\b${pattern}\\b`;
    const matches = doc.match(new RegExp(pattern, flags));
    findCount.innerText = matches ? `${matches.length}개` : "없음";
  } catch {
    findCount.innerText = "오류";
  }
}

findInput.addEventListener("input", applySearchQuery);
replaceInput.addEventListener("input", applySearchQuery);

findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (e.shiftKey) {
      findPrevious(editorView);
    } else {
      findNext(editorView);
    }
  } else if (e.key === "Escape") {
    closeSearch();
  }
});

replaceInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    btnReplaceOne.click();
  } else if (e.key === "Escape") {
    closeSearch();
  }
});

btnFindNext.addEventListener("click", () => findNext(editorView));
btnFindPrev.addEventListener("click", () => findPrevious(editorView));
btnSearchClose.addEventListener("click", closeSearch);

btnCaseMatch.addEventListener("click", () => {
  isCaseSensitive = !isCaseSensitive;
  btnCaseMatch.classList.toggle("active", isCaseSensitive);
  applySearchQuery();
});
btnWordMatch.addEventListener("click", () => {
  isWholeWord = !isWholeWord;
  btnWordMatch.classList.toggle("active", isWholeWord);
  applySearchQuery();
});
btnRegexMatch.addEventListener("click", () => {
  isRegexp = !isRegexp;
  btnRegexMatch.classList.toggle("active", isRegexp);
  applySearchQuery();
});

btnReplaceOne.addEventListener("click", () => {
  applySearchQuery();
  replaceNext(editorView);
});

btnReplaceAll.addEventListener("click", () => {
  applySearchQuery();
  replaceAll(editorView);
});

// ----------------------------------------------------
// 9. 상태바 업데이트
// ----------------------------------------------------
function updateStatusBar() {
  const state = editorView.state;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  const col = pos - line.from + 1;

  statusPos.innerText = `줄 ${line.number}, 열 ${col}`;
  statusLength.innerText = `${state.doc.length.toLocaleString()}자 (${state.doc.lines.toLocaleString()}줄)`;

  const currentActive = tabs.find((t) => t.id === activeTabId);
  const modeName = currentActive ? getLanguageLabel(currentActive.name) : "Plain Text";
  statusMode.innerText = modeName;
  statusEncoding.innerText = "UTF-8";
}

// ----------------------------------------------------
// 10. 파일 열기 및 저장
// ----------------------------------------------------
const SUPPORTED_FILTERS = [
  { name: "자주 쓰는 텍스트/스크립트", extensions: ["txt", "md", "py", "ts", "tsx", "js", "html", "css", "json", "yaml", "yml", "xml", "rs"] },
  { name: "문서 및 텍스트 (*.txt, *.md)", extensions: ["txt", "md"] },
  { name: "프로그래밍 소스 (*.py, *.ts, *.js, *.rs, *.html)", extensions: ["py", "ts", "tsx", "js", "html", "css", "rs"] },
  { name: "데이터 및 설정 (*.json, *.yaml, *.xml)", extensions: ["json", "yaml", "yml", "xml"] },
  { name: "모든 파일 (*.*)", extensions: ["*"] },
];

async function handleOpenFile() {
  try {
    const selected = await open({
      multiple: false,
      filters: SUPPORTED_FILTERS,
    });

    if (selected && typeof selected === "string") {
      const fileContent = await readTextFile(selected);
      const fileName = selected.split(/[\\/]/).pop() || "문서.txt";

      const currentTab = tabs.find((t) => t.id === activeTabId);
      if (currentTab && !currentTab.path && !currentTab.isDirty && currentTab.content === "") {
        currentTab.name = fileName;
        currentTab.path = selected;
        currentTab.content = normalizeText(fileContent);
        currentTab.isDirty = false;
        switchTab(currentTab.id);
      } else {
        createNewTab(fileName, fileContent, selected);
      }
    }
  } catch (err) {
    showNotice("파일 열기 실패", String(err));
  }
}

async function handleSaveFile() {
  const currentTab = tabs.find((t) => t.id === activeTabId);
  if (!currentTab) return;

  if (!currentTab.path) {
    await handleSaveAsFile();
    return;
  }

  const currentContent = editorView.state.doc.toString();
  try {
    await writeTextFile(currentTab.path, currentContent);
    currentTab.content = normalizeText(currentContent);
    currentTab.isDirty = false;
    renderTabs();
    updateStatusBar();
  } catch (err) {
    showNotice("저장 실패", String(err));
  }
}

async function handleSaveAsFile() {
  const currentTab = tabs.find((t) => t.id === activeTabId);
  if (!currentTab) return;

  const currentContent = editorView.state.doc.toString();

  try {
    const savePath = await save({
      defaultPath: currentTab.path || currentTab.name,
      filters: SUPPORTED_FILTERS,
    });

    if (!savePath) return;

    await writeTextFile(savePath, currentContent);
    currentTab.path = savePath;
    currentTab.name = savePath.split(/[\\/]/).pop() || currentTab.name;
    currentTab.content = normalizeText(currentContent);
    currentTab.isDirty = false;

    editorView.dispatch({
      effects: languageCompartment.reconfigure(getLanguageSupport(currentTab.name)),
    });

    renderTabs();
    updateStatusBar();
  } catch (err) {
    showNotice("다른 이름으로 저장 실패", String(err));
  }
}

// ----------------------------------------------------
// 11. 메뉴바 및 단축키 바인딩
// ----------------------------------------------------
document.querySelectorAll(".menu-item").forEach((item) => {
  item.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = item.classList.contains("open");
    document.querySelectorAll(".menu-item").forEach((m) => m.classList.remove("open"));
    if (!isOpen) item.classList.add("open");
  });

  item.addEventListener("mouseenter", () => {
    const hasAnyOpen = document.querySelector(".menu-item.open");
    if (hasAnyOpen) {
      document.querySelectorAll(".menu-item").forEach((m) => m.classList.remove("open"));
      item.classList.add("open");
    }
  });
});

window.addEventListener("click", () => {
  document.querySelectorAll(".menu-item").forEach((m) => m.classList.remove("open"));
});

document.getElementById("m-new-tab")!.addEventListener("click", () => createNewTab());
document.getElementById("m-open")!.addEventListener("click", handleOpenFile);
document.getElementById("m-save")!.addEventListener("click", handleSaveFile);
document.getElementById("m-save-as")!.addEventListener("click", handleSaveAsFile);
document.getElementById("m-close")!.addEventListener("click", () => activeTabId && closeTab(activeTabId));

document.getElementById("m-undo")!.addEventListener("click", () => undo(editorView));
document.getElementById("m-redo")!.addEventListener("click", () => redo(editorView));
document.getElementById("m-find")!.addEventListener("click", () => openSearch(false));
document.getElementById("m-replace")!.addEventListener("click", () => openSearch(true));

document.getElementById("m-toggle-md")!.addEventListener("click", toggleMarkdownPreview);
document.getElementById("m-toggle-wrap")!.addEventListener("click", toggleWordWrap);

document.getElementById("m-shortcuts")!.addEventListener("click", () => {
  showNotice(
    "Notepad-- 핵심 단축키 안내",
    "• Ctrl + T / N : 새 탭 열기\n" +
    "• Ctrl + O : 파일 열기\n" +
    "• Ctrl + S : 파일 저장\n" +
    "• Ctrl + Shift + S : 다른 이름으로 저장\n" +
    "• Ctrl + W : 현재 탭 닫기 (휠 클릭도 가능)\n" +
    "• Ctrl + F : 찾기 바 열기\n" +
    "• Ctrl + H : 바꾸기 바 열기\n" +
    "• Ctrl + P : 마크다운 실시간 뷰어 분할 토글\n" +
    "• 라인 넘버 클릭/드래그 : 줄 단위 전체 선택\n" +
    "• 탐색기 파일 드래그앤드롭 : 새 탭으로 즉시 열기\n" +
    "• Esc : 검색창 및 팝업 닫기"
  );
});

document.getElementById("m-about")!.addEventListener("click", () => {
  showNotice(
    "Notepad-- 정보",
    "Notepad-- v0.1.0\n군더더기를 뺀 초경량 개발자 전용 에디터\nBuilt with Tauri v2 + CodeMirror 6"
  );
});

btnNewTab.addEventListener("click", () => createNewTab());
btnOpenFile.addEventListener("click", handleOpenFile);
btnSaveFile.addEventListener("click", handleSaveFile);

window.addEventListener(
  "keydown",
  (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      handleSaveAsFile();
    } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      handleSaveFile();
    } else if (e.ctrlKey && (e.key.toLowerCase() === "n" || e.key.toLowerCase() === "t")) {
      e.preventDefault();
      createNewTab();
    } else if (e.ctrlKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      handleOpenFile();
    } else if (e.ctrlKey && e.key.toLowerCase() === "w") {
      e.preventDefault();
      if (activeTabId) closeTab(activeTabId);
    } else if (e.ctrlKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openSearch(false);
    } else if (e.ctrlKey && e.key.toLowerCase() === "h") {
      e.preventDefault();
      openSearch(true);
    } else if (e.ctrlKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      toggleMarkdownPreview();
    } else if (e.key === "F1") {
      e.preventDefault();
      document.getElementById("m-shortcuts")!.click();
    } else if (e.key === "Escape") {
      closeSearch();
    }
  },
  { capture: true }
);

// ----------------------------------------------------
// 12. 드래그 앤 드롭 파일 열기
// ----------------------------------------------------
async function openDroppedFilePath(filePath: string) {
  try {
    const fileContent = await readTextFile(filePath);
    const fileName = filePath.split(/[\\/]/).pop() || "문서.txt";

    const currentTab = tabs.find((t) => t.id === activeTabId);
    if (currentTab && !currentTab.path && !currentTab.isDirty && currentTab.content === "") {
      currentTab.name = fileName;
      currentTab.path = filePath;
      currentTab.content = normalizeText(fileContent);
      currentTab.isDirty = false;
      switchTab(currentTab.id);
    } else {
      createNewTab(fileName, fileContent, filePath);
    }
  } catch (err) {
    console.error("드롭 파일 열기 실패:", err);
  }
}

try {
  getCurrentWebview().onDragDropEvent(async (event) => {
    if (event.payload.type === "drop" && event.payload.paths && event.payload.paths.length > 0) {
      for (const p of event.payload.paths) {
        await openDroppedFilePath(p);
      }
    }
  });
} catch (err) {
  console.warn("드래그 앤 드롭 리스너 등록 실패:", err);
}

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// ----------------------------------------------------
// 13. 초기 실행
// ----------------------------------------------------
createNewTab("새 텍스트.txt", "# Notepad-- 에 오신 것을 환영합니다!\n\n- 파일 저장 및 다른 이름으로 저장(Ctrl+Shift+S) 지원\n- 왼쪽 라인 넘버 클릭/드래그로 줄 단위 선택 가능\n- 파일 탐색기에서 파일을 끌어다 놓으면 새 탭으로 즉시 열립니다.\n");