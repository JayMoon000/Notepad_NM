import { basicSetup, EditorView } from "codemirror";
import { EditorState, Compartment } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { indentWithTab, undo, redo } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { marked } from "marked";
import { domToBlob } from "modern-screenshot";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { openUrl } from "@tauri-apps/plugin-opener";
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
  savedContent: string;
  isDirty: boolean;
}

interface SessionBackupTab {
  name: string;
  path: string | null;
  content: string;
  savedContent: string;
  isDirty: boolean;
}

interface SessionBackupPayload {
  version: 1;
  savedAt: number;
  activeIndex: number;
  tabs: SessionBackupTab[];
}

interface OpenedFilePayload {
  path: string;
  content: string;
}

type ThemeMode = "light" | "dark";
type ConfirmResult = "primary" | "secondary" | "cancel";
const THEME_STORAGE_KEY = "tl-pad-theme";
const SESSION_BACKUP_KEY = "tl-pad-session-backup";
const SESSION_BACKUP_DEBOUNCE_MS = 1000;

function loadSavedTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "dark" || saved === "light") {
      return saved;
    }
  } catch {
    // localStorage 접근 불가 환경에서는 기본 라이트 모드 사용
  }
  return "light";
}

let tabs: EditorTab[] = [];
let activeTabId: string = "";
let currentTheme: ThemeMode = loadSavedTheme();
let isMarkdownPreview = false;
let isWordWrap = true;
let isSwitchingTab = false; // 탭 교체 중 dirty 오감지 방지 플래그

// 검색 옵션 상태
let isCaseSensitive = false;
let isWholeWord = false;
let isRegexp = false;

const languageCompartment = new Compartment();
const wrapCompartment = new Compartment();
const editorThemeCompartment = new Compartment();
const highlightCompartment = new Compartment();

// DOM 참조
const tabStrip = document.getElementById("tab-strip")!;
const btnNewTab = document.getElementById("btn-new-tab")!;
const btnOpenFile = document.getElementById("btn-open-file")!;
const btnSaveFile = document.getElementById("btn-save-file")!;
const btnToggleMd = document.getElementById("btn-toggle-md")!;
const btnToggleWrap = document.getElementById("btn-toggle-wrap")!;
const btnCapture = document.getElementById("btn-capture")!;
const btnToggleTheme = document.getElementById("btn-toggle-theme")!;
const themeIconMoon = document.getElementById("theme-icon-moon")!;
const themeIconSun = document.getElementById("theme-icon-sun")!;
const themeToggleLabel = document.getElementById("theme-toggle-label")!;
const menuToggleThemeLabel = document.getElementById("m-toggle-theme-label")!;
const statusBrandBtn = document.getElementById("status-brand")!;

const editorContainer = document.getElementById("editor-container")!;
const previewContainer = document.getElementById("preview-container")!;

const statusBar = document.getElementById("status-bar")!;
const statusMessage = document.getElementById("status-message")!;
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
const modalAboutLinks = document.getElementById("modal-about-links")!;
const modalCloseBtn = document.getElementById("modal-close-btn")!;

const confirmModal = document.getElementById("confirm-modal")!;
const confirmModalTitle = document.getElementById("confirm-modal-title")!;
const confirmModalBody = document.getElementById("confirm-modal-body")!;
const confirmPrimaryBtn = document.getElementById("confirm-primary-btn")!;
const confirmSecondaryBtn = document.getElementById("confirm-secondary-btn")!;
const confirmCancelBtn = document.getElementById("confirm-cancel-btn")!;

const recoveryBanner = document.getElementById("recovery-banner")!;
const recoveryBannerText = document.getElementById("recovery-banner-text")!;
const recoveryBannerClose = document.getElementById("recovery-banner-close")!;

let confirmResolver: ((result: ConfirmResult) => void) | null = null;
let sessionBackupTimer: number | null = null;
let isHandlingCloseRequest = false;

function showNotice(title: string, message: string) {
  modalTitle.innerText = title;
  modalBody.innerText = message;
  modalAboutLinks.classList.add("hidden");
  customModal.classList.remove("hidden");
}

document.querySelectorAll<HTMLAnchorElement>("[data-external-url]").forEach((link) => {
  link.addEventListener("click", (e) => {
    e.preventDefault();
    const url = link.dataset.externalUrl;
    if (!url) return;
    void openUrl(url).catch((err) => {
      showNotice("외부 링크 열기 실패", String(err));
    });
  });
});

modalCloseBtn.addEventListener("click", () => {
  customModal.classList.add("hidden");
  editorView.focus();
});

function showConfirmDialog(options: {
  title: string;
  message: string;
  primaryLabel: string;
  secondaryLabel: string;
  cancelLabel?: string;
}): Promise<ConfirmResult> {
  if (confirmResolver) {
    resolveConfirmDialog("cancel");
  }
  confirmModalTitle.innerText = options.title;
  confirmModalBody.innerText = options.message;
  confirmPrimaryBtn.innerText = options.primaryLabel;
  confirmSecondaryBtn.innerText = options.secondaryLabel;
  confirmCancelBtn.innerText = options.cancelLabel ?? "취소";
  confirmModal.classList.remove("hidden");
  confirmPrimaryBtn.focus();

  return new Promise<ConfirmResult>((resolve) => {
    confirmResolver = resolve;
  });
}

function resolveConfirmDialog(result: ConfirmResult) {
  confirmModal.classList.add("hidden");
  const resolver = confirmResolver;
  confirmResolver = null;
  if (resolver) {
    resolver(result);
  }
  editorView.focus();
}

confirmPrimaryBtn.addEventListener("click", () => resolveConfirmDialog("primary"));
confirmSecondaryBtn.addEventListener("click", () => resolveConfirmDialog("secondary"));
confirmCancelBtn.addEventListener("click", () => resolveConfirmDialog("cancel"));

recoveryBannerClose.addEventListener("click", () => {
  recoveryBanner.classList.add("hidden");
  editorView.focus();
});

function showRecoveryBanner(dirtyCount: number) {
  recoveryBannerText.innerText = `비정상 종료로 저장되지 않았던 이전 세션의 문서 ${dirtyCount}개를 자동 복구했습니다.`;
  recoveryBanner.classList.remove("hidden");
}

// 줄바꿈 정규화 (\r\n -> \n)
function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

// ----------------------------------------------------
// 2. ToolLab 라이트(기본) & 딥 다크 테마 + 고대비 구문 강조 팔레트
// ----------------------------------------------------
const customLightTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "#ffffff",
      color: "#191f28",
      fontSize: "14px",
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Consolas", "Fira Code", "Pretendard", monospace',
    },
    ".cm-content": {
      caretColor: "#2563eb",
      padding: "10px 0",
    },
    "&.cm-focused .cm-cursor": {
      borderLeftColor: "#2563eb",
      borderLeftWidth: "2px",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(37, 99, 235, 0.16) !important",
    },
    ".cm-gutters": {
      backgroundColor: "#f3f5f8",
      color: "#64748b",
      borderRight: "1px solid #cbd5e1",
      paddingRight: "8px",
    },
    ".cm-activeLine": {
      backgroundColor: "#f8fafc",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "#eff6ff",
      color: "#1d4ed8",
      fontWeight: "600",
    },
  },
  { dark: false }
);

const lightHighContrastHighlight = HighlightStyle.define([
  {
    tag: [t.propertyName, t.attributeName, t.definition(t.name), t.function(t.variableName), t.link, t.url],
    color: "#1d4ed8",
  },
  {
    tag: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4],
    color: "#1d4ed8",
    fontWeight: "700",
  },
  {
    tag: [t.string, t.special(t.string), t.regexp, t.inserted],
    color: "#047857",
  },
  {
    tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom, t.escape, t.constant(t.name)],
    color: "#b45309",
    fontWeight: "600",
  },
  {
    tag: [t.keyword, t.modifier, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword],
    color: "#6d28d9",
    fontWeight: "600",
  },
  {
    tag: [t.operator, t.tagName, t.typeName, t.className, t.namespace, t.macroName, t.meta, t.processingInstruction],
    color: "#be185d",
  },
  {
    tag: [t.emphasis],
    color: "#be185d",
    fontStyle: "italic",
  },
  {
    tag: [t.strong],
    color: "#191f28",
    fontWeight: "700",
  },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment, t.quote],
    color: "#64748b",
    fontStyle: "italic",
  },
  {
    tag: [t.punctuation, t.bracket, t.separator],
    color: "#334155",
  },
  {
    tag: [t.variableName],
    color: "#191f28",
  },
  {
    tag: [t.deleted, t.invalid],
    color: "#dc2626",
  },
]);

const customDarkTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "transparent",
      color: "#f8fafc",
      fontSize: "14px",
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Consolas", "Fira Code", "Pretendard", monospace',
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

const darkHighContrastHighlight = HighlightStyle.define([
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
      editorThemeCompartment.of(currentTheme === "dark" ? customDarkTheme : customLightTheme),
      highlightCompartment.of(
        syntaxHighlighting(currentTheme === "dark" ? darkHighContrastHighlight : lightHighContrastHighlight)
      ),
      indentedLineWrap,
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

function applyTheme(theme: ThemeMode, persist = true) {
  currentTheme = theme;
  const isDark = theme === "dark";

  document.body.classList.toggle("dark-theme", isDark);
  document.body.classList.toggle("light-theme", !isDark);

  themeIconMoon.classList.toggle("hidden", isDark);
  themeIconSun.classList.toggle("hidden", !isDark);
  themeToggleLabel.innerText = isDark ? "라이트" : "다크";
  menuToggleThemeLabel.innerText = isDark ? "라이트 모드로 전환" : "다크 모드로 전환";
  btnToggleTheme.setAttribute(
    "title",
    isDark ? "라이트 모드로 전환 (Ctrl+Shift+D)" : "다크 모드로 전환 (Ctrl+Shift+D)"
  );

  editorView.dispatch({
    effects: [
      editorThemeCompartment.reconfigure(isDark ? customDarkTheme : customLightTheme),
      highlightCompartment.reconfigure(
        syntaxHighlighting(isDark ? darkHighContrastHighlight : lightHighContrastHighlight)
      ),
    ],
  });

  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }
}

function toggleTheme() {
  applyTheme(currentTheme === "dark" ? "light" : "dark", true);
}

applyTheme(currentTheme, false);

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
// 6. 탭 시스템 & 임시 세션 백업/복구
// ----------------------------------------------------
function syncActiveTabContent() {
  const currentActive = tabs.find((t) => t.id === activeTabId);
  if (!currentActive) return;
  const currentDoc = normalizeText(editorView.state.doc.toString());
  currentActive.content = currentDoc;
  currentActive.isDirty = currentDoc !== currentActive.savedContent;
}

function clearSessionBackup() {
  if (sessionBackupTimer !== null) {
    window.clearTimeout(sessionBackupTimer);
    sessionBackupTimer = null;
  }
  try {
    window.localStorage.removeItem(SESSION_BACKUP_KEY);
  } catch {
    // ignore storage errors
  }
}

function persistSessionBackupNow() {
  if (sessionBackupTimer !== null) {
    window.clearTimeout(sessionBackupTimer);
    sessionBackupTimer = null;
  }

  syncActiveTabContent();

  const hasDirtyTab = tabs.some((t) => t.isDirty);
  if (!hasDirtyTab) {
    clearSessionBackup();
    return;
  }

  const activeIndex = Math.max(
    0,
    tabs.findIndex((t) => t.id === activeTabId)
  );
  const payload: SessionBackupPayload = {
    version: 1,
    savedAt: Date.now(),
    activeIndex,
    tabs: tabs.map((t) => ({
      name: t.name,
      path: t.path,
      content: t.content,
      savedContent: t.savedContent,
      isDirty: t.isDirty,
    })),
  };

  try {
    window.localStorage.setItem(SESSION_BACKUP_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn("세션 임시 백업 저장 실패:", err);
  }
}

function scheduleSessionBackup() {
  if (sessionBackupTimer !== null) {
    window.clearTimeout(sessionBackupTimer);
  }
  sessionBackupTimer = window.setTimeout(() => {
    sessionBackupTimer = null;
    persistSessionBackupNow();
  }, SESSION_BACKUP_DEBOUNCE_MS);
}

function loadSessionBackup(): SessionBackupPayload | null {
  try {
    const raw = window.localStorage.getItem(SESSION_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionBackupPayload>;
    if (!parsed || !Array.isArray(parsed.tabs) || parsed.tabs.length === 0) {
      return null;
    }
    const validTabs: SessionBackupTab[] = parsed.tabs
      .filter((t): t is SessionBackupTab => Boolean(t && typeof t.name === "string" && typeof t.content === "string"))
      .map((t) => {
        const content = normalizeText(t.content);
        const savedContent = typeof t.savedContent === "string" ? normalizeText(t.savedContent) : "";
        const isDirty = Boolean(t.isDirty) || content !== savedContent;
        return {
          name: t.name,
          path: typeof t.path === "string" ? t.path : null,
          content,
          savedContent,
          isDirty,
        };
      });

    if (validTabs.length === 0 || !validTabs.some((t) => t.isDirty)) {
      return null;
    }

    const activeIndex =
      typeof parsed.activeIndex === "number" && parsed.activeIndex >= 0 && parsed.activeIndex < validTabs.length
        ? parsed.activeIndex
        : 0;

    return {
      version: 1,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : Date.now(),
      activeIndex,
      tabs: validTabs,
    };
  } catch {
    return null;
  }
}

function createNewTab(
  name = "제목 없음.txt",
  content = "",
  path: string | null = null,
  options?: { savedContent?: string; isDirty?: boolean; activate?: boolean }
): EditorTab {
  const cleanContent = normalizeText(content);
  const savedContent =
    options?.savedContent !== undefined ? normalizeText(options.savedContent) : cleanContent;
  const isDirty = options?.isDirty !== undefined ? options.isDirty : cleanContent !== savedContent;

  const newTab: EditorTab = {
    id: `tab-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    name,
    path,
    content: cleanContent,
    savedContent,
    isDirty,
  };
  tabs.push(newTab);
  renderTabs();
  if (options?.activate !== false) {
    switchTab(newTab.id);
  }
  return newTab;
}

function renderTabs() {
  const existingTabDoms = tabStrip.querySelectorAll(".tab-item");
  existingTabDoms.forEach((el) => el.remove());

  tabs.forEach((tab) => {
    const tabEl = document.createElement("div");
    tabEl.className = `tab-item ${tab.id === activeTabId ? "active" : ""} ${tab.isDirty ? "is-dirty" : ""}`;
    tabEl.dataset.id = tab.id;
    tabEl.title = `${tab.path || tab.name}${tab.isDirty ? " (저장되지 않음)" : ""}`;

    const titleSpan = document.createElement("span");
    titleSpan.className = "tab-title";
    titleSpan.innerText = tab.name;
    tabEl.appendChild(titleSpan);

    if (tab.isDirty) {
      const dirtyDot = document.createElement("span");
      dirtyDot.className = "tab-dirty-dot";
      dirtyDot.innerText = "•";
      dirtyDot.setAttribute("aria-label", "저장되지 않음");
      tabEl.appendChild(dirtyDot);
    }

    const closeSpan = document.createElement("span");
    closeSpan.className = "tab-close";
    closeSpan.innerHTML = "&times;";
    closeSpan.onclick = (e) => {
      e.stopPropagation();
      void closeTab(tab.id);
    };
    tabEl.appendChild(closeSpan);

    tabEl.onclick = () => switchTab(tab.id);

    tabEl.onauxclick = (e) => {
      if (e.button === 1) {
        e.preventDefault();
        void closeTab(tab.id);
      }
    };

    tabStrip.insertBefore(tabEl, btnNewTab);
  });
}

function switchTab(tabId: string) {
  const targetTab = tabs.find((t) => t.id === tabId);
  if (!targetTab) return;

  // 현재 활성 탭 본문 보존 (다른 탭으로 전환할 때만)
  const currentActive = tabs.find((t) => t.id === activeTabId);
  if (currentActive && currentActive.id !== tabId) {
    currentActive.content = normalizeText(editorView.state.doc.toString());
    currentActive.isDirty = currentActive.content !== currentActive.savedContent;
  }

  activeTabId = tabId;
  isSwitchingTab = true;

  editorView.dispatch({
    changes: { from: 0, to: editorView.state.doc.length, insert: targetTab.content },
    effects: languageCompartment.reconfigure(getLanguageSupport(targetTab.name)),
  });

  isSwitchingTab = false;

  renderTabs();
  const activeTabEl = tabStrip.querySelector<HTMLElement>(".tab-item.active");
  activeTabEl?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  updateStatusBar();

  if (isMarkdownPreview) {
    updateMarkdownPreview();
  }
}

async function closeTab(tabId: string) {
  if (confirmResolver) return;

  syncActiveTabContent();

  const targetIdx = tabs.findIndex((t) => t.id === tabId);
  if (targetIdx === -1) return;

  const targetTab = tabs[targetIdx];
  if (targetTab.isDirty) {
    const choice = await showConfirmDialog({
      title: "저장하지 않은 변경 사항",
      message: `'${targetTab.name}'의 변경 사항을 저장하시겠습니까?`,
      primaryLabel: "저장",
      secondaryLabel: "저장 안 함",
      cancelLabel: "취소",
    });

    if (choice === "cancel") return;

    if (choice === "primary") {
      const saved = await saveTab(targetTab);
      if (!saved) return;
    }
  }

  const latestIdx = tabs.findIndex((t) => t.id === tabId);
  if (latestIdx === -1) return;
  tabs.splice(latestIdx, 1);

  if (tabs.length === 0) {
    createNewTab();
    persistSessionBackupNow();
    return;
  }

  if (activeTabId === tabId) {
    const nextIdx = Math.max(0, latestIdx - 1);
    switchTab(tabs[nextIdx].id);
  } else {
    renderTabs();
  }

  persistSessionBackupNow();
}

function handleDocumentChange() {
  const currentActive = tabs.find((t) => t.id === activeTabId);
  if (!currentActive) return;

  const currentDoc = normalizeText(editorView.state.doc.toString());
  currentActive.content = currentDoc;
  const isChanged = currentDoc !== currentActive.savedContent;

  if (currentActive.isDirty !== isChanged) {
    currentActive.isDirty = isChanged;
    renderTabs();
  }

  scheduleSessionBackup();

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
// 9. 상태바 업데이트 & 화면 캡처
// ----------------------------------------------------
let statusNoticeTimer: number | null = null;
let isCapturing = false;

function showStatusNotice(message: string, isError = false, durationMs = 2500) {
  if (statusNoticeTimer !== null) {
    window.clearTimeout(statusNoticeTimer);
    statusNoticeTimer = null;
  }

  statusMessage.innerText = message;
  statusMessage.classList.toggle("error", isError);
  statusMessage.classList.remove("hidden");
  statusBar.classList.add("is-noticing");

  statusNoticeTimer = window.setTimeout(() => {
    statusMessage.classList.add("hidden");
    statusMessage.classList.remove("error");
    statusBar.classList.remove("is-noticing");
    statusNoticeTimer = null;
    updateStatusBar();
  }, durationMs);
}

async function handleCaptureScreen() {
  if (isCapturing) return;
  isCapturing = true;

  btnCapture.blur();
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  document.body.classList.add("is-capturing");

  try {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });

    const targetEl = document.getElementById("app") || document.body;
    const blob = await domToBlob(targetEl, {
      type: "image/png",
      scale: window.devicePixelRatio || 1,
      width: window.innerWidth,
      height: window.innerHeight,
      backgroundColor: currentTheme === "dark" ? "#0b0f19" : "#ffffff",
      features: {
        restoreScrollPosition: true,
      },
    });

    if (!blob) {
      throw new Error("PNG 이미지 생성에 실패했습니다.");
    }

    if (!navigator.clipboard || typeof ClipboardItem === "undefined") {
      throw new Error("현재 환경에서 이미지 클립보드 복사를 지원하지 않습니다.");
    }

    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": blob }),
    ]);

    showStatusNotice("화면 캡처가 클립보드에 복사되었습니다.", false, 2500);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    showStatusNotice(`캡처 실패: ${errMsg}`, true, 2500);
  } finally {
    document.body.classList.remove("is-capturing");
    isCapturing = false;
    editorView.focus();
  }
}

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

function normalizeFilePath(filePath: string): string {
  return filePath.trim().replace(/\\/g, "/").toLowerCase();
}

function findExistingTabByPath(filePath: string): EditorTab | undefined {
  const target = normalizeFilePath(filePath);
  return tabs.find((t) => t.path !== null && normalizeFilePath(t.path) === target);
}

function loadFileIntoEditor(filePath: string, fileContent: string) {
  const existingTab = findExistingTabByPath(filePath);
  if (existingTab) {
    switchTab(existingTab.id);
    editorView.focus();
    return;
  }

  const fileName = filePath.split(/[\\/]/).pop() || "문서.txt";
  const currentTab = tabs.find((t) => t.id === activeTabId);

  if (currentTab && !currentTab.path && !currentTab.isDirty && currentTab.content === "") {
    const cleanContent = normalizeText(fileContent);
    currentTab.name = fileName;
    currentTab.path = filePath;
    currentTab.content = cleanContent;
    currentTab.savedContent = cleanContent;
    currentTab.isDirty = false;
    switchTab(currentTab.id);
  } else {
    createNewTab(fileName, fileContent, filePath);
  }
  editorView.focus();
}

async function handleOpenFile() {
  try {
    const selected = await open({
      multiple: false,
      filters: SUPPORTED_FILTERS,
    });

    if (selected && typeof selected === "string") {
      const existingTab = findExistingTabByPath(selected);
      if (existingTab) {
        switchTab(existingTab.id);
        editorView.focus();
        return;
      }
      const fileContent = await readTextFile(selected);
      loadFileIntoEditor(selected, fileContent);
    }
  } catch (err) {
    showNotice("파일 열기 실패", String(err));
  }
}

function getTabRawContent(tab: EditorTab): string {
  if (tab.id === activeTabId) {
    return editorView.state.doc.toString();
  }
  return tab.content;
}

async function saveTab(tab: EditorTab): Promise<boolean> {
  if (!tab.path) {
    return saveTabAs(tab);
  }

  const currentContent = getTabRawContent(tab);
  try {
    await writeTextFile(tab.path, currentContent);
    const normalized = normalizeText(currentContent);
    tab.content = normalized;
    tab.savedContent = normalized;
    tab.isDirty = false;
    renderTabs();
    updateStatusBar();
    persistSessionBackupNow();
    return true;
  } catch (err) {
    showNotice("저장 실패", String(err));
    return false;
  }
}

async function saveTabAs(tab: EditorTab): Promise<boolean> {
  const currentContent = getTabRawContent(tab);

  try {
    const savePath = await save({
      defaultPath: tab.path || tab.name,
      filters: SUPPORTED_FILTERS,
    });

    if (!savePath) return false;

    await writeTextFile(savePath, currentContent);
    const normalized = normalizeText(currentContent);
    tab.path = savePath;
    tab.name = savePath.split(/[\\/]/).pop() || tab.name;
    tab.content = normalized;
    tab.savedContent = normalized;
    tab.isDirty = false;

    if (tab.id === activeTabId) {
      editorView.dispatch({
        effects: languageCompartment.reconfigure(getLanguageSupport(tab.name)),
      });
    }

    renderTabs();
    updateStatusBar();
    persistSessionBackupNow();
    return true;
  } catch (err) {
    showNotice("다른 이름으로 저장 실패", String(err));
    return false;
  }
}

async function handleSaveFile(): Promise<boolean> {
  const currentTab = tabs.find((t) => t.id === activeTabId);
  if (!currentTab) return false;
  return saveTab(currentTab);
}

async function handleSaveAsFile(): Promise<boolean> {
  const currentTab = tabs.find((t) => t.id === activeTabId);
  if (!currentTab) return false;
  return saveTabAs(currentTab);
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
document.getElementById("m-close")!.addEventListener("click", () => {
  if (activeTabId) void closeTab(activeTabId);
});

document.getElementById("m-undo")!.addEventListener("click", () => undo(editorView));
document.getElementById("m-redo")!.addEventListener("click", () => redo(editorView));
document.getElementById("m-find")!.addEventListener("click", () => openSearch(false));
document.getElementById("m-replace")!.addEventListener("click", () => openSearch(true));

document.getElementById("m-toggle-md")!.addEventListener("click", toggleMarkdownPreview);
document.getElementById("m-toggle-wrap")!.addEventListener("click", toggleWordWrap);
document.getElementById("m-toggle-theme")!.addEventListener("click", toggleTheme);

function showAboutModal() {
  showNotice(
    "TL Pad 정보",
    "TL Pad v2.0.0 — by ToolLab (toollab.org)\n군더더기를 뺀 초경량 멀티탭 텍스트·마크다운·코드 에디터\nBuilt with Tauri v2 + CodeMirror 6"
  );
  modalAboutLinks.classList.remove("hidden");
}

document.getElementById("m-shortcuts")!.addEventListener("click", () => {
  showNotice(
    "TL Pad 핵심 단축키 안내",
    "• Ctrl + T / N : 새 탭 열기\n" +
    "• Ctrl + O : 파일 열기\n" +
    "• Ctrl + S : 파일 저장\n" +
    "• Ctrl + Shift + S : 다른 이름으로 저장\n" +
    "• Ctrl + W : 현재 탭 닫기 (휠 클릭도 가능)\n" +
    "• Ctrl + F : 찾기 바 열기\n" +
    "• Ctrl + H : 바꾸기 바 열기\n" +
    "• Ctrl + P : 마크다운 실시간 뷰어 분할 토글\n" +
    "• Ctrl + Shift + C : 현재 화면 캡처 (클립보드 복사)\n" +
    "• Ctrl + Shift + D : 라이트 / 다크 모드 전환\n" +
    "• 라인 넘버 클릭/드래그 : 줄 단위 전체 선택\n" +
    "• 탐색기 파일 드래그앤드롭 : 새 탭으로 즉시 열기\n" +
    "• Esc : 검색창 및 팝업 닫기"
  );
});

document.getElementById("m-about")!.addEventListener("click", showAboutModal);
statusBrandBtn.addEventListener("click", showAboutModal);

tabStrip.addEventListener(
  "wheel",
  (e: WheelEvent) => {
    if (tabStrip.scrollWidth <= tabStrip.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      (e.currentTarget as HTMLElement).scrollLeft += e.deltaY;
    }
  },
  { passive: false }
);

btnNewTab.addEventListener("click", () => createNewTab());
btnOpenFile.addEventListener("click", handleOpenFile);
btnSaveFile.addEventListener("click", handleSaveFile);
btnCapture.addEventListener("click", () => {
  void handleCaptureScreen();
});
btnToggleTheme.addEventListener("click", toggleTheme);

window.addEventListener(
  "keydown",
  (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      handleSaveAsFile();
    } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      handleSaveFile();
    } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      void handleCaptureScreen();
    } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      toggleTheme();
    } else if (e.ctrlKey && (e.key.toLowerCase() === "n" || e.key.toLowerCase() === "t")) {
      e.preventDefault();
      createNewTab();
    } else if (e.ctrlKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      handleOpenFile();
    } else if (e.ctrlKey && e.key.toLowerCase() === "w") {
      e.preventDefault();
      if (activeTabId) void closeTab(activeTabId);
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
      if (!confirmModal.classList.contains("hidden")) {
        resolveConfirmDialog("cancel");
      } else if (!customModal.classList.contains("hidden")) {
        customModal.classList.add("hidden");
        editorView.focus();
      } else {
        closeSearch();
      }
    }
  },
  { capture: true }
);

// ----------------------------------------------------
// 12. 드래그 앤 드롭 파일 열기
// ----------------------------------------------------
async function bringWindowToFront() {
  try {
    const appWindow = getCurrentWindow();
    await appWindow.unminimize();
    await appWindow.setAlwaysOnTop(true);
    await appWindow.setFocus();
    await appWindow.setAlwaysOnTop(false);
    editorView.focus();
  } catch (err) {
    console.warn("창 포커스 전환 실패:", err);
  }
}

async function openDroppedFilePath(filePath: string) {
  try {
    const existingTab = findExistingTabByPath(filePath);
    if (existingTab) {
      switchTab(existingTab.id);
      editorView.focus();
      return;
    }

    const payload = await invoke<OpenedFilePayload | null>("read_cli_file", { path: filePath }).catch(() => null);
    const fileContent = payload ? payload.content : await readTextFile(filePath);
    loadFileIntoEditor(filePath, fileContent);
  } catch (err) {
    console.error("파일 열기 실패:", err);
  }
}

try {
  getCurrentWebview().onDragDropEvent(async (event) => {
    if (event.payload.type === "drop" && event.payload.paths && event.payload.paths.length > 0) {
      for (const p of event.payload.paths) {
        await openDroppedFilePath(p);
      }
      await bringWindowToFront();
    }
  });
} catch (err) {
  console.warn("드래그 앤 드롭 리스너 등록 실패:", err);
}

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// ----------------------------------------------------
// 13. 초기 실행 (CLI 실행 인자 확인 및 싱글 인스턴스 이벤트 연동)
// ----------------------------------------------------
async function registerSingleInstanceListener() {
  try {
    await listen<string>("open-file-from-cli", async (event) => {
      const filePath = event.payload;
      if (!filePath || filePath.startsWith("-")) return;

      const existingTab = findExistingTabByPath(filePath);
      if (existingTab) {
        switchTab(existingTab.id);
      } else {
        await openDroppedFilePath(filePath);
      }
      await bringWindowToFront();
    });
  } catch (err) {
    console.warn("싱글 인스턴스 이벤트 리스너 등록 실패:", err);
  }
}

async function handleAppCloseRequest() {
  if (isHandlingCloseRequest) return;
  isHandlingCloseRequest = true;

  try {
    syncActiveTabContent();
    const dirtyTabs = tabs.filter((t) => t.isDirty);

    if (dirtyTabs.length === 0) {
      clearSessionBackup();
      await invoke("confirm_app_exit");
      return;
    }

    const dirtyList = dirtyTabs.map((t) => `• ${t.name}`).join("\n");
    const choice = await showConfirmDialog({
      title: "저장하지 않은 문서 확인",
      message: `저장하지 않은 문서가 ${dirtyTabs.length}개 있습니다.\n종료하기 전에 저장하시겠습니까?\n\n${dirtyList}`,
      primaryLabel: "모두 저장 후 종료",
      secondaryLabel: "저장하지 않고 종료",
      cancelLabel: "취소",
    });

    if (choice === "cancel") {
      return;
    }

    if (choice === "secondary") {
      clearSessionBackup();
      await invoke("confirm_app_exit");
      return;
    }

    for (const tab of dirtyTabs) {
      switchTab(tab.id);
      const saved = await saveTab(tab);
      if (!saved) {
        return;
      }
    }

    clearSessionBackup();
    await invoke("confirm_app_exit");
  } finally {
    isHandlingCloseRequest = false;
  }
}

async function registerAppCloseListener() {
  try {
    await listen("app-close-requested", () => {
      void handleAppCloseRequest();
    });
  } catch (err) {
    console.warn("앱 종료 확인 리스너 등록 실패:", err);
  }
}

function restoreSessionBackupIfAvailable(): boolean {
  const backup = loadSessionBackup();
  if (!backup) return false;

  tabs = [];
  activeTabId = "";

  backup.tabs.forEach((tab) => {
    createNewTab(tab.name, tab.content, tab.path, {
      savedContent: tab.savedContent,
      isDirty: tab.isDirty,
      activate: false,
    });
  });

  const targetTab = tabs[backup.activeIndex] || tabs[0];
  if (targetTab) {
    switchTab(targetTab.id);
  }

  const dirtyCount = tabs.filter((t) => t.isDirty).length;
  showRecoveryBanner(dirtyCount);
  persistSessionBackupNow();
  return true;
}

async function initApp() {
  await registerSingleInstanceListener();
  await registerAppCloseListener();

  const restored = restoreSessionBackupIfAvailable();
  if (!restored) {
    createNewTab("제목 없음.txt", "");
  }

  try {
    const openedFile = await invoke<OpenedFilePayload | null>("get_opened_file");
    if (openedFile && openedFile.path && !openedFile.path.startsWith("-")) {
      loadFileIntoEditor(openedFile.path, openedFile.content);
      editorView.focus();
      return;
    }
  } catch (err) {
    console.warn("실행 인자 파일 확인 실패:", err);
  }

  if (restored) {
    editorView.focus();
    return;
  }

  // 전달된 파일이 없을 경우 기본 환영 안내 탭 표시 (수정 전까지 isDirty = false 유지)
  const currentTab = tabs.find((t) => t.id === activeTabId);
  if (currentTab && !currentTab.path && !currentTab.isDirty && currentTab.content === "") {
    const welcomeText = normalizeText(
      "# TL Pad 에 오신 것을 환영합니다!\n\n- ToolLab Master CI 라이트 모드(기본) 및 우측 상단 원클릭 다크 모드 전환(Ctrl+Shift+D) 지원\n- 우측 상단 [캡처] 버튼(Ctrl+Shift+C)으로 작성 중인 문서/코드 화면을 깔끔한 이미지로 저장·복사할 수 있습니다.\n- 파일 저장 및 다른 이름으로 저장(Ctrl+Shift+S) 지원\n- 왼쪽 라인 넘버 클릭/드래그로 줄 단위 선택 가능\n- 파일 탐색기에서 파일을 끌어다 놓으면 새 탭으로 즉시 열립니다.\n"
    );
    currentTab.name = "새 텍스트.txt";
    currentTab.content = welcomeText;
    currentTab.savedContent = welcomeText;
    currentTab.isDirty = false;
    switchTab(currentTab.id);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void initApp();
  });
} else {
  void initApp();
}