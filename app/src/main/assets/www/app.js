(() => {
  "use strict";

  const THEMES = [
    ["notebooklm", "Crayon Sketchbook", "#f7f0df"],
    ["classic", "Classic", "#f5efdc"],
    ["instagram", "Instagram", "#f8d9ec"],
    ["facebook", "Facebook", "#dceaff"],
    ["online-dark", "Online Dark", "#17191c"],
    ["chatgpt-dark", "ChatGPT Dark", "#17191c"],
    ["whatsapp", "WhatsApp", "#17191c"],
    ["youtube-dark", "YouTube Dark", "#17191c"]
  ];
  const LANGUAGES = [
    "Auto (Match Question)", "Amharic (አማርኛ)", "Afaan Oromo", "Tigrigna (ትግርኛ)",
    "Somali (Af-Soomaali)", "Sidama (Sidaamu Afoo)", "Wolaytta", "Hadiyya",
    "Afar (Qafar af)", "English", "Arabic", "French", "Swahili", "Spanish"
  ];
  const CLOUD_MODELS = {
    gemini: [["gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite"], ["gemini-helium", "Gemini Helium"]],
    openai: [["gpt-4o-mini", "GPT-4o mini"], ["gpt-4o", "GPT-4o"]]
  };
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const state = {
    books: [], notes: [], models: [], settings: {}, downloads: new Set(), activeRequest: null, stream: null,
    proofByPage: {}, pendingAction: null, selectedVisualHtml: "", visualRequest: false,
    calcExpression: "", degrees: true, toastTimer: null, lastPrompt: "",
    nllb: {ready: false, loaded: false, downloading: false, downloadedBytes: 0, partialBytes: 0, totalBytes: 630016302, percent: 0},
    translationRequest: null
  };

  window.addEventListener("DOMContentLoaded", initialize);
  window.EthioStudyEvent = handleNativeEvent;

  function initialize() {
    populateLanguageSelect();
    populateThemes();
    bindControls();
    try {
      const data = JSON.parse(EthioStudy.bootstrap());
      applyBootstrap(data);
    } catch (error) {
      toast(`Could not initialize local storage: ${error.message}`);
    }
    renderCalculatorKeys();
    updateVisualFrame();
  }

  function applyBootstrap(data) {
    state.books = data.books || [];
    state.notes = data.notes || [];
    state.models = data.models || [];
    state.nllb = data.nllb || state.nllb;
    state.settings = data.settings || {};
    renderBooks();
    renderModels();
    renderNotes();
    renderWorkspaceFiles(data.files || []);
    applyTheme(state.settings.theme || "notebooklm");
    $("#languageSelect").value = state.settings.language || LANGUAGES[0];
    $("#providerToggle").checked = state.settings.provider !== "offline";
    $("#providerSelect").value = state.settings.cloudProvider || (state.settings.provider === "openai" ? "openai" : "gemini");
    $("#agentToggle").setAttribute("aria-pressed", String(state.settings.agentic === true));
    $("#agentToggle").textContent = `Agentic: ${state.settings.agentic ? "ON" : "OFF"}`;
    $("#keyProvider").value = state.settings.cloudProvider || (state.settings.provider === "openai" ? "openai" : "gemini");
    setProviderView();
    populateCloudModels();
    updateKeyStatus(state.settings);
    renderNllbStatus();
    const currentModel = state.models.find(model => model.id === state.settings.selectedModel);
    if (currentModel) $("#modelSelect").value = currentModel.id;
    renderModels();
    updateModelActivationStatus();
  }

  function bindControls() {
    $$(".nav-item").forEach(button => button.addEventListener("click", () => showScreen(button.dataset.screen)));
    $("#providerToggle").addEventListener("change", () => {
      const provider = $("#providerToggle").checked ? $("#providerSelect").value : "offline";
      EthioStudy.saveSetting("provider", provider);
      setProviderView();
    });
    $("#providerSelect").addEventListener("change", () => {
      state.settings.cloudProvider = $("#providerSelect").value;
      populateCloudModels();
      $("#keyProvider").value = $("#providerSelect").value;
      EthioStudy.saveSetting("cloudProvider", $("#providerSelect").value);
      const provider = $("#providerToggle").checked ? $("#providerSelect").value : "offline";
      EthioStudy.saveSetting("provider", provider);
    });
    $("#keyProvider").addEventListener("change", event => {
      $("#providerSelect").value = event.target.value;
      state.settings.cloudProvider = event.target.value;
      EthioStudy.saveSetting("cloudProvider", event.target.value);
      populateCloudModels();
      if ($("#providerToggle").checked) EthioStudy.saveSetting("provider", event.target.value);
    });
    $("#cloudModelSelect").addEventListener("change", event => {
      const key = cloudModelSettingKey($("#providerSelect").value);
      state.settings.cloudModel = event.target.value;
      state.settings[key] = event.target.value;
      EthioStudy.saveSetting("cloudModel", event.target.value);
      EthioStudy.saveSetting(key, event.target.value);
    });
    $("#modelSelect").addEventListener("change", event => {
      EthioStudy.saveSetting("selectedModel", event.target.value);
      renderModels();
    });
    $("#loadModelButton").addEventListener("click", () => EthioStudy.loadModel($("#modelSelect").value));
    $("#languageSelect").addEventListener("change", event => EthioStudy.saveSetting("language", event.target.value));
    $("#nllbLicenseConsent").addEventListener("change", event => {
      state.nllb.licenseAccepted = event.target.checked;
      EthioStudy.saveSetting("nllbLicenseAccepted", String(event.target.checked));
      renderNllbStatus();
    });
    $("#nllbInput").addEventListener("input", updateTranslationControls);
    $("#agentToggle").addEventListener("click", () => {
      const enabled = $("#agentToggle").getAttribute("aria-pressed") !== "true";
      $("#agentToggle").setAttribute("aria-pressed", String(enabled));
      $("#agentToggle").textContent = `Agentic: ${enabled ? "ON" : "OFF"}`;
      EthioStudy.saveSetting("agentic", String(enabled));
      toast(`Agentic Mode ${enabled ? "enabled" : "disabled"}. Actions still ask for approval.`);
    });
    $("#plusButton").addEventListener("click", () => $("#quickMenu").classList.toggle("hidden"));
    $("#questionInput").addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendQuestion();
      }
    });
    $("#chatMessages").addEventListener("click", event => {
      const proof = event.target.closest("[data-proof]");
      if (proof) {
        event.preventDefault();
        requestPageProof(Number(proof.dataset.book), Number(proof.dataset.page));
      }
    });
    $("#visualCode").addEventListener("input", () => {
      state.selectedVisualHtml = $("#visualCode").value;
      updateVisualFrame();
    });
  }

  function handleNativeEvent(event) {
    if (!event || typeof event !== "object") return;
    const id = String(event.id || "");
    const data = event.data || {};
    switch (event.event) {
      case "sourceAdded":
        refreshBooks();
        toast(`Indexed “${data.title || "source"}”.`);
        break;
      case "booksChanged":
        state.books = Array.isArray(data) ? data : [];
        renderBooks();
        break;
      case "modelImported":
        refreshModels();
        toast(`Imported ${data.name}.`);
        break;
      case "modelsChanged":
        state.models = Array.isArray(data) ? data : [];
        renderModels();
        break;
      case "nllbDownloadProgress":
        state.nllb = {...state.nllb, ...data, downloading: true};
        renderNllbStatus();
        break;
      case "nllbDownloadComplete":
      case "nllbDownloadCancelled":
      case "nllbModelLoaded":
      case "nllbModelUnloaded":
      case "nllbModelDeleted":
        state.nllb = {...state.nllb, ...data, downloading: false};
        renderNllbStatus();
        if (event.event === "nllbDownloadComplete") toast("NLLB model verified and ready. Load it to translate offline.");
        if (event.event === "nllbDownloadCancelled") toast("Download paused. Verified partial files are kept for resume.");
        if (event.event === "nllbModelLoaded") {
          state.models = state.models.map(model => ({...model, active: false}));
          renderModels();
          $("#personaStrip").textContent = "NLLB · Translation active";
          toast("NLLB translator loaded. Hakim was unloaded to protect available memory.");
        }
        if (event.event === "nllbModelUnloaded") {
          state.models = state.models.map(model => ({...model, active: false}));
          renderModels();
          updateModelActivationStatus();
          toast("NLLB translator unloaded; its downloaded files are kept.");
        }
        if (event.event === "nllbModelDeleted") toast("NLLB model files deleted.");
        break;
      case "nllbTranslationComplete":
        if (id !== state.translationRequest) break;
        $("#nllbOutput").textContent = String(data.text || "");
        state.translationRequest = null;
        updateTranslationControls();
        break;
      case "downloadProgress":
        updateDownloadProgress(id, data);
        break;
      case "downloadComplete":
        state.downloads.delete(id);
        refreshModels();
        toast("Model download complete. Load and activate it to start offline chat.");
        break;
      case "downloadCancelled":
        state.downloads.delete(id);
        refreshModels();
        toast("Download paused. Its partial file is kept so you can resume.");
        break;
      case "modelLoaded":
        state.settings.selectedModel = data.id;
        $("#modelSelect").value = data.id;
        state.models = state.models.map(model => ({...model, active: model.id === data.id}));
        renderModels();
        updateModelActivationStatus();
        toast(`${data.name} loaded and active for offline chat.`);
        break;
      case "chatStarted":
        if (id !== state.activeRequest) break;
        state.activeRequest = id;
        state.proofByPage = data.proofs || {};
        state.stream = {started: performance.now(), tokenTimes: [], tokens: 0, text: "", element: null, question: state.lastPrompt, stage: "Starting native inference"};
        $("#stopButton").classList.remove("hidden");
        $("#sendButton").classList.add("hidden");
        $("#tokenRate").textContent = state.stream.stage;
        $("#personaStrip").textContent = data.model || "Hakim";
        createStreamingMessage(data.model || "Hakim");
        break;
      case "chatProgress":
        if (id !== state.activeRequest || !state.stream) break;
        state.stream.stage = String(data.stage || "Running on device");
        if (state.stream.element) $(".live-indicator", state.stream.element).textContent = state.stream.stage;
        $("#tokenRate").textContent = state.stream.stage;
        break;
      case "chatToken":
        if (id !== state.activeRequest || !state.stream) break;
        {
          const now = performance.now();
          state.stream.tokenTimes.push(now);
          while (state.stream.tokenTimes.length > 2 &&
                 state.stream.tokenTimes[0] < now - 5000) {
            state.stream.tokenTimes.shift();
          }
        }
        state.stream.text += String(data.text || "");
        state.stream.tokens += 1;
        scheduleStreamingMessageUpdate(state.stream);
        break;
      case "chatComplete":
        if (id !== state.activeRequest) break;
        finishStreamingMessage(data.cancelled !== true, data.cancelled === true);
        break;
      case "pageProof":
        $("#proofTitle").textContent = `${data.title} · page ${data.page}`;
        $("#proofText").textContent = data.text;
        $("#proofDialog").classList.remove("hidden");
        break;
      case "notesChanged":
        state.notes = Array.isArray(data) ? data : [];
        renderNotes();
        toast("Pinned to your notes.");
        break;
      case "filesChanged":
        renderWorkspaceFiles(data);
        break;
      case "keyImported":
        $("#apiKeyInput").value = "";
        state.settings.openaiKeySaved = Boolean(data.openai || state.settings.openaiKeySaved);
        state.settings.geminiKeySaved = Boolean(data.gemini || state.settings.geminiKeySaved);
        updateKeyStatus(state.settings);
        toast("API key file imported and encrypted on this device.");
        break;
      case "error":
        if (state.downloads.delete(id)) refreshModels();
        if (id && id === state.activeRequest) finishStreamingMessage(false, false, data.message);
        if (id === state.translationRequest) {
          state.translationRequest = null;
          updateTranslationControls();
        }
        if (id === "nllb-200") refreshNllbStatus();
        toast(data.message || "The requested operation failed.");
        break;
      default:
        break;
    }
  }

  function showScreen(name) {
    $$(".screen").forEach(screen => screen.classList.toggle("active", screen.id === `screen-${name}`));
    $$(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.screen === name));
    $("#quickMenu").classList.add("hidden");
    if (name === "studio") refreshWorkspaceFiles();
  }

  function setProviderView() {
    const online = $("#providerToggle").checked;
    $("#offlineModels").classList.toggle("hidden", online);
    $("#onlineModels").classList.toggle("hidden", !online);
    $("#connectionBadge").classList.toggle("online", online);
    $("#connectionBadge").innerHTML = `<i></i> ${online ? "Cloud AI" : "On device"}`;
    EthioStudy.saveSetting("provider", online ? $("#providerSelect").value : "offline");
  }

  function renderModels() {
    const selected = $("#modelSelect").value || state.settings.selectedModel || "hakim-0.5b";
    $("#modelSelect").innerHTML = state.models.map(model =>
      `<option value="${escapeAttr(model.id)}">${escapeHtml(model.label)}</option>`).join("");
    if (state.models.some(model => model.id === selected)) $("#modelSelect").value = selected;
    $("#modelCards").innerHTML = state.models.map(model => {
      const chosen = model.id === $("#modelSelect").value;
      const active = model.active === true;
      const downloading = state.downloads.has(model.id);
      const action = model.downloaded
        ? `${active ? `<button disabled>Active</button>` : `<button onclick="event.stopPropagation();loadModel('${escapeAttr(model.id)}')">Load &amp; activate</button>`}<button class="danger" onclick="event.stopPropagation();deleteModel('${escapeAttr(model.id)}')">Delete</button>`
        : downloading
          ? `<button class="danger" onclick="event.stopPropagation();cancelModelDownload('${escapeAttr(model.id)}')">Pause</button>`
          : `<button onclick="event.stopPropagation();startModelDownload('${escapeAttr(model.id)}')">${model.partialBytes ? "Resume" : "Download"}</button>${model.partialBytes ? `<button class="danger" onclick="event.stopPropagation();deleteModel('${escapeAttr(model.id)}')">Delete</button>` : ""}`;
      return `<article class="model-card ${chosen ? "selected" : ""} ${active ? "active-model" : ""}" onclick="selectModel('${escapeAttr(model.id)}')">
        <div class="model-name">${escapeHtml(model.label)}${active ? `<span class="model-active-badge">ACTIVE</span>` : ""}</div><div class="model-meta">${escapeHtml(model.repo || "Local GGUF")}<br>${model.downloaded ? formatBytes(model.bytes) : `${escapeHtml(model.size || "Imported")} · ${model.partialBytes ? `${formatBytes(model.partialBytes)} resumable` : "one-time download"}`}</div>
        <div class="download-track ${downloading ? "" : "hidden"}" id="progress-${escapeAttr(model.id)}"><div class="download-fill"></div></div><div class="download-status" id="status-${escapeAttr(model.id)}">${model.partialBytes && !downloading ? `${formatBytes(model.partialBytes)} saved · resume supported` : ""}</div>
        <div class="model-card-actions">${action}</div></article>`;
    }).join("");
    const current = state.models.find(model => model.id === $("#modelSelect").value);
    const activateButton = $("#loadModelButton");
    activateButton.textContent = current?.active ? "Active model"
      : current?.downloaded ? "Load & activate" : "Download model first";
    activateButton.disabled = !current?.downloaded || current.active === true;
    updateModelActivationStatus();
  }

  function updateModelActivationStatus() {
    const active = state.models.find(model => model.active === true);
    const selected = state.models.find(model => model.id === $("#modelSelect").value);
    if (active && active.id === selected?.id) {
      $("#activeModelStatus").textContent = `${active.label} is active in memory and will answer offline chat.`;
      $("#personaStrip").textContent = `Hakim · ${active.label} · Active`;
    } else if (active && selected) {
      $("#activeModelStatus").textContent = `${active.label} is active. ${selected.label} is selected; load and activate it to switch.`;
      $("#personaStrip").textContent = `Hakim · ${active.label} · Active`;
    } else if (selected?.downloaded) {
      $("#activeModelStatus").textContent = `${selected.label} is downloaded but not active. Tap “Load & activate” before chatting offline.`;
      $("#personaStrip").textContent = "Hakim · Activate a model to chat";
    } else {
      $("#activeModelStatus").textContent = "No active Hakim model. Download one, then load and activate it for offline chat.";
      $("#personaStrip").textContent = "Hakim · Activate a model to chat";
    }
  }

  function renderNllbStatus() {
    const nllb = state.nllb;
    $("#nllbLicenseConsent").checked = Boolean(nllb.licenseAccepted);
    const done = Number(nllb.downloadedBytes) || 0;
    const partial = Number(nllb.partialBytes) || 0;
    const total = Number(nllb.totalBytes) || 630016302;
    const percent = nllb.downloading
      ? Math.min(100, Math.floor(((Number(nllb.overallBytes) || done + partial) * 100) / total))
      : Number(nllb.percent) || Math.floor((done * 100) / total);
    $("#nllbProgressFill").style.width = `${percent}%`;
    $("#nllbProgressTrack").classList.toggle("hidden", !nllb.downloading && done === 0 && partial === 0);
    $("#nllbProgressText").textContent = nllb.downloading
      ? `${nllb.file || "Model files"} · ${formatBytes(Number(nllb.received) || 0)} / ${formatBytes(Number(nllb.fileBytes) || 0)}`
      : `${formatBytes(done)} / ${formatBytes(total)}${partial ? ` · ${formatBytes(partial)} resumable` : ""}`;
    $("#nllbStatus").textContent = nllb.loaded ? "Loaded · runs offline"
      : nllb.downloading ? "Downloading NLLB files…"
        : nllb.ready ? "Downloaded and verified · ready to load"
          : "Model not installed";
    $("#nllbDownloadButton").classList.toggle("hidden", nllb.ready);
    $("#nllbDownloadButton").disabled = !nllb.licenseAccepted || nllb.downloading;
    $("#nllbDownloadButton").textContent = partial ? "Resume download" : "Download · 630 MB";
    $("#nllbCancelDownloadButton").classList.toggle("hidden", !nllb.downloading);
    $("#nllbLoadButton").classList.toggle("hidden", !nllb.ready || nllb.loaded);
    $("#nllbUnloadButton").classList.toggle("hidden", !nllb.loaded);
    $("#nllbDeleteButton").classList.toggle("hidden", done === 0 && partial === 0);
    $("#nllbDeleteButton").disabled = nllb.downloading;
    updateTranslationControls();
  }

  function updateTranslationControls() {
    if (!$("#nllbTranslateButton")) return;
    $("#nllbTranslateButton").disabled = !state.nllb.loaded ||
      !$("#nllbInput").value.trim() || Boolean(state.translationRequest);
    $("#nllbTranslateButton").classList.toggle("hidden", Boolean(state.translationRequest));
    $("#nllbCancelTranslationButton").classList.toggle("hidden", !state.translationRequest);
  }

  function refreshNllbStatus() {
    try {
      state.nllb = JSON.parse(EthioStudy.nllbStatus());
      renderNllbStatus();
    } catch (_) {
      toast("Could not refresh offline translator status.");
    }
  }

  window.startNllbDownload = () => {
    if (!state.nllb.licenseAccepted) return toast("Accept the model license before downloading.");
    EthioStudy.startNllbDownload();
  };
  window.deleteNllbModel = () => {
    EthioStudy.deleteNllbModel();
  };
  window.translateOffline = () => {
    const text = $("#nllbInput").value.trim();
    if (!text) return toast("Enter text to translate.");
    if (state.translationRequest) return;
    const requestId = makeId();
    state.translationRequest = requestId;
    $("#nllbOutput").textContent = "Translating on this device…";
    updateTranslationControls();
    EthioStudy.translateOffline(text, $("#nllbSourceLanguage").value, $("#nllbTargetLanguage").value, requestId);
  };
  window.cancelOfflineTranslation = () => {
    if (state.translationRequest) {
      $("#nllbOutput").textContent = "Stopping translation…";
      EthioStudy.cancelOfflineTranslation();
    }
  };

  window.selectModel = id => {
    $("#modelSelect").value = id;
    EthioStudy.saveSetting("selectedModel", id);
    renderModels();
  };
  window.loadModel = id => EthioStudy.loadModel(id);
  window.startModelDownload = id => {
    state.downloads.add(id);
    renderModels();
    EthioStudy.startDownload(id);
  };
  window.cancelModelDownload = id => EthioStudy.cancelDownload(id);
  window.deleteModel = id => {
    EthioStudy.deleteModel(id);
    setTimeout(refreshModels, 200);
  };
  function updateDownloadProgress(id, progress) {
    const track = $(`#progress-${CSS.escape(id)}`);
    if (!track) return;
    track.classList.remove("hidden");
    const fill = $(".download-fill", track);
    const status = $(`#status-${CSS.escape(id)}`);
    const percent = Number(progress.percent);
    fill.style.width = percent >= 0 ? `${percent}%` : "34%";
    status.textContent = `${formatBytes(progress.received)}${progress.total > 0 ? ` / ${formatBytes(progress.total)} · ${percent}%` : " downloaded"}`;
  }

  function renderBooks() {
    const count = state.books.length;
    $("#bookCount").textContent = count ? `${count} source${count === 1 ? "" : "s"} · check books to include in tutor search` : "No sources indexed";
    $("#bookList").innerHTML = count ? state.books.map(book => `<article class="book-row">
      <input class="book-check" type="checkbox" ${book.selected ? "checked" : ""} aria-label="Include ${escapeAttr(book.title)}"
        onchange="EthioStudy.setBookSelected(${Number(book.id)},this.checked)">
      <div class="book-main"><div class="book-title">${escapeHtml(book.title)} <span class="page-badge">${Number(book.pages) || 0} ${book.kind === "pdf" ? "pages" : "chunks"}</span></div>
        <div class="book-meta">${escapeHtml((book.kind || "source").toUpperCase())} · ${book.selected ? "Included in search" : "Not selected"}</div></div>
      <button class="delete-button" aria-label="Delete ${escapeAttr(book.title)}" onclick="deleteBook(${Number(book.id)})">Delete</button></article>`).join("") :
      `<div class="empty-state">Add a PDF, TXT, Markdown, Python, JSON, CSV file, or a textbook URL.<br>Indexed passages are stored locally.</div>`;
  }
  window.deleteBook = id => EthioStudy.deleteBook(id);

  function renderNotes() {
    $("#notesList").innerHTML = state.notes.length ? state.notes.map(note => `<article class="note-row">
      <div class="note-main"><div class="note-title">${escapeHtml(note.title)}</div><div class="note-content">${escapeHtml(note.content)}</div></div>
      <button class="text-button" onclick="copyText(${JSON.stringify(note.content)})">Copy</button></article>`).join("") :
      `<div class="empty-state">Pin useful tutor answers to keep them here.</div>`;
  }

  function populateLanguageSelect() {
    $("#languageSelect").innerHTML = LANGUAGES.map(language => `<option>${escapeHtml(language)}</option>`).join("");
  }
  function populateThemes() {
    $("#themeGrid").innerHTML = THEMES.map(([id, label, color]) =>
      `<button class="theme-choice" data-theme-choice="${id}" onclick="chooseTheme('${id}')"><i class="theme-dot" style="background:${color}"></i>${escapeHtml(label)}</button>`).join("");
  }
  window.chooseTheme = id => {
    applyTheme(id);
    EthioStudy.saveSetting("theme", id);
  };
  window.saveApiKey = () => {
    const provider = $("#keyProvider").value;
    const key = $("#apiKeyInput").value.trim();
    if (!key) return toast("Paste an API key first.");
    EthioStudy.saveApiKey(provider, key);
    $("#apiKeyInput").value = "";
    state.settings[provider === "openai" ? "openaiKeySaved" : "geminiKeySaved"] = true;
    updateKeyStatus(state.settings);
    toast("API key encrypted and saved on this device.");
  };
  function updateKeyStatus(settings) {
    const saved = $("#keyProvider").value === "openai" ? settings.openaiKeySaved : settings.geminiKeySaved;
    $("#keyStatus").textContent = `${$("#keyProvider").value === "openai" ? "OpenAI" : "Gemini"} key ${saved ? "is saved securely on this device." : "has not been saved."}`;
  }
  function applyTheme(id) {
    if (!THEMES.some(theme => theme[0] === id)) id = "notebooklm";
    document.body.dataset.theme = id;
    $$(".theme-choice").forEach(button => button.classList.toggle("active", button.dataset.themeChoice === id));
  }
  function populateCloudModels() {
    const provider = $("#providerSelect").value;
    $("#cloudModelSelect").innerHTML = CLOUD_MODELS[provider].map(([value, title]) =>
      `<option value="${value}">${title}</option>`).join("");
    const key = cloudModelSettingKey(provider);
    let desired = state.settings[key] || (state.settings.cloudProvider === provider ? state.settings.cloudModel : "");
    if (provider === "gemini" && ["gemini-2.0-flash", "gemini-2.5-flash"].includes(desired)) desired = "";
    const selected = CLOUD_MODELS[provider].some(model => model[0] === desired) ? desired : CLOUD_MODELS[provider][0][0];
    $("#cloudModelSelect").value = selected;
    state.settings.cloudProvider = provider;
    state.settings.cloudModel = selected;
    state.settings[key] = selected;
    EthioStudy.saveSetting("cloudModel", selected);
    EthioStudy.saveSetting(key, selected);
  }
  function cloudModelSettingKey(provider) {
    return provider === "openai" ? "cloudModelOpenai" : "cloudModelGemini";
  }

  function refreshBooks() {
    try {
      const data = JSON.parse(EthioStudy.bootstrap());
      state.books = data.books || [];
      renderBooks();
    } catch (_) {
      toast("Could not refresh the source library.");
    }
  }
  function refreshModels() {
    try {
      const data = JSON.parse(EthioStudy.bootstrap());
      state.models = data.models || [];
      state.settings = { ...state.settings, ...(data.settings || {}) };
      renderModels();
      const currentModel = state.models.find(model => model.id === state.settings.selectedModel);
      $("#personaStrip").textContent = currentModel ? `Hakim · ${currentModel.label}` : "Hakim · Choose a model";
    } catch (_) {
      toast("Could not refresh downloaded models.");
    }
  }
  function refreshWorkspaceFiles() {
    try { renderWorkspaceFiles(JSON.parse(EthioStudy.workspaceFiles())); }
    catch (_) { toast("Could not read workspace files."); }
  }
  function renderWorkspaceFiles(files) {
    const panel = $("#filesPanel");
    if (!panel) return;
    const rows = Array.isArray(files) ? files : [];
    $("#workspaceFiles").innerHTML = rows.length ? rows.map(file => `<article class="book-row">
      <div class="book-main"><div class="book-title">${escapeHtml(file.name)}</div><div class="book-meta">${formatBytes(file.bytes)}</div></div>
      <button class="delete-button" onclick="deleteWorkspaceFile('${escapeAttr(file.name)}')">Delete</button></article>`).join("") :
      `<div class="empty-state">No files yet. Create a local .txt, .md, .html, or .csv file.</div>`;
  }
  window.deleteWorkspaceFile = name => EthioStudy.deleteWorkspaceFile(name);
  window.createWorkspaceFile = () => {
    $("#fileDialog").classList.remove("hidden");
    $("#newFileName").focus();
  };
  window.saveWorkspaceFile = () => {
    const name = $("#newFileName").value.trim();
    if (!name) return toast("Enter a file name.");
    EthioStudy.writeWorkspaceFile(name, $("#newFileContents").value);
    $("#fileDialog").classList.add("hidden");
    $("#newFileName").value = "";
    $("#newFileContents").value = "";
  };

  function openUrlDialog() {
    $("#urlDialog").classList.remove("hidden");
    $("#urlInput").focus();
  }
  window.openUrlDialog = openUrlDialog;
  window.closeModal = id => {
    $(`#${id}`).classList.add("hidden");
    if (id === "approvalDialog") state.pendingAction = null;
  };
  window.submitUrl = () => {
    const address = $("#urlInput").value.trim();
    if (!/^https?:\/\//i.test(address)) return toast("Enter a valid HTTP or HTTPS URL.");
    const requestId = makeId();
    $("#urlDialog").classList.add("hidden");
    EthioStudy.addWebPage(address, requestId);
    toast("Fetching page text and indexing locally…");
  };

  window.setPrompt = text => {
    showScreen("chat");
    $("#questionInput").value = text;
    $("#questionInput").focus();
  };
  window.sendQuestion = () => {
    const question = $("#questionInput").value.trim();
    if (!question) return;
    if (state.activeRequest) return toast("Wait for the current answer or stop it first.");
    state.lastPrompt = question;
    appendMessage("user", question);
    $("#questionInput").value = "";
    const id = makeId();
    state.activeRequest = id;
    state.stream = {started: performance.now(), tokenTimes: [], tokens: 0, text: "", element: null, question};
    $("#sendButton").classList.add("hidden");
    $("#stopButton").classList.remove("hidden");
    $("#tokenRate").textContent = "Preparing…";
    EthioStudy.chat(question, id);
  };

  function createStreamingMessage(persona) {
    if (state.stream?.element) return;
    const card = document.createElement("article");
    card.className = "message assistant";
    card.innerHTML = `<div class="message-head"><span>${escapeHtml(persona)}</span><span class="live-indicator">${escapeHtml(state.stream?.stage || "Thinking…")}</span></div><div class="message-content"></div><div class="message-progress"></div>`;
    $("#chatMessages").appendChild(card);
    state.stream.element = card;
    $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
  }
  function updateStreamingMessage() {
    if (!state.stream?.element) createStreamingMessage("Hakim");
    const message = state.stream.element;
    $(".message-content", message).innerHTML = markdownHtml(state.stream.text);
    const times = state.stream.tokenTimes;
    const elapsed = times.length > 1 ? (times[times.length - 1] - times[0]) / 1000 : 0;
    const rate = elapsed > 0 ? (times.length - 1) / elapsed : 0;
    const rateLabel = rate > 0 ? `${rate.toFixed(1)} tok/s` : "Measuring decode speed…";
    $(".live-indicator", message).textContent = rateLabel;
    $(".message-progress", message).textContent = `${state.stream.tokens} streamed token pieces`;
    $("#tokenRate").textContent = rateLabel;
    $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
  }
  function scheduleStreamingMessageUpdate(stream) {
    if (stream.renderScheduled) return;
    stream.renderScheduled = true;
    requestAnimationFrame(() => {
      if (state.stream !== stream) return;
      stream.renderScheduled = false;
      updateStreamingMessage();
    });
  }
  function finishStreamingMessage(success = true, cancelled = false, failureMessage = "") {
    const stream = state.stream;
    if (stream?.element) {
      updateStreamingMessage();
      $(".live-indicator", stream.element).textContent = success ? "Complete" : cancelled ? "Stopped" : "Failed";
      $(".message-progress", stream.element).textContent = "";
      if (!success && !cancelled && !stream.text) {
        $(".message-content", stream.element).textContent = failureMessage || "The model failed before returning an answer.";
      }
      if (success) addMessageActions(stream.element, stream.text, stream.question);
      if (state.visualRequest && success) showVisualFromResponse(stream.text);
    }
    state.activeRequest = null;
    state.stream = null;
    state.visualRequest = false;
    $("#stopButton").classList.add("hidden");
    $("#sendButton").classList.remove("hidden");
    $("#tokenRate").textContent = "";
    $("#questionInput").focus();
  }
  function appendMessage(role, text) {
    const card = document.createElement("article");
    card.className = `message ${role}`;
    card.innerHTML = `<div class="message-head"><span>${role === "user" ? "You" : role === "assistant" ? "Hakim" : "Study desk"}</span></div><div class="message-content">${markdownHtml(text)}</div>`;
    $("#chatMessages").appendChild(card);
    $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
    return card;
  }
  function addMessageActions(card, answer, promptText) {
    if ($(".message-actions", card)) return;
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const copy = button("Copy", () => copyText(answer));
    const pin = button("＋ Pin", () => EthioStudy.saveNote((promptText || "Study note").slice(0, 75), answer));
    const copyPrompt = button("Copy Prompt", () => copyText(promptText || ""));
    actions.append(copy, pin, copyPrompt);
    card.appendChild(actions);
  }
  window.clearChat = () => {
    if (state.activeRequest) EthioStudy.stopChat();
    state.activeRequest = null;
    state.stream = null;
    state.proofByPage = {};
    $("#chatMessages").innerHTML = `<article class="welcome-card"><span class="welcome-emoji">✎</span><h2>Learn from your own books.</h2><p>Pick a downloaded Hakim model for private offline chat, or choose a cloud provider in Sources. Textbook answers include clickable page proof.</p><div class="quick-prompts"><button onclick="requestAgent('visual')">Visual HTML</button><button onclick="requestAgent('youtube')">Play YouTube</button><button onclick="requestAgent('files')">Files</button><button onclick="setPrompt('Please explain in Amharic: ')">በአማርኛ</button></div></article>`;
    $("#sendButton").classList.remove("hidden");
    $("#stopButton").classList.add("hidden");
    $("#tokenRate").textContent = "";
  };

  function markdownHtml(markdown) {
    const codeBlocks = [];
    let text = escapeHtml(String(markdown || ""));
    text = text.replace(/&lt;think&gt;([\s\S]*?)&lt;\/think&gt;/gi, (_, content) => {
      const key = `@@THINK${codeBlocks.length}@@`;
      codeBlocks.push(`<details class="think-box"><summary>Thinking (tap to expand)</summary><div>${content.replace(/\n/g, "<br>")}</div></details>`);
      return key;
    });
    text = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, language, code) => {
      const key = `@@CODE${codeBlocks.length}@@`;
      codeBlocks.push(`<pre><code>${code}</code></pre>`);
      return key;
    });
    const inline = value => value
      .replace(/\[p\.(\d+)\](?:\s*\[proof:(\d+):(\d+)\])?/g, (_, page, bookId) => {
        const resolvedBook = bookId || state.proofByPage[page];
        return resolvedBook ? `<a class="proof-link" data-proof="1" data-book="${escapeAttr(resolvedBook)}" data-page="${escapeAttr(page)}">[p.${page}]</a>` : `<span class="proof-link">[p.${page}]</span>`;
      })
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.+?)\*/g, "<em>$1</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
    const lines = text.split(/\r?\n/);
    const result = [];
    let listType = null;
    const closeList = () => { if (listType) { result.push(`</${listType}>`); listType = null; } };
    for (const line of lines) {
      const trimmed = line.trim();
      const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
      const bullet = trimmed.match(/^[-*]\s+(.+)$/);
      const numbered = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (!trimmed) { closeList(); continue; }
      if (trimmed.startsWith("@@CODE") || trimmed.startsWith("@@THINK")) {
        closeList(); result.push(trimmed); continue;
      }
      if (heading) { closeList(); const level = Math.min(heading[1].length + 1, 4); result.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue; }
      if (trimmed.startsWith("&gt;")) { closeList(); result.push(`<blockquote>${inline(trimmed.replace(/^&gt;\s?/, ""))}</blockquote>`); continue; }
      if (bullet || numbered) {
        const type = bullet ? "ul" : "ol";
        if (listType !== type) { closeList(); listType = type; result.push(`<${type}>`); }
        result.push(`<li>${inline((bullet || numbered)[1])}</li>`);
        continue;
      }
      closeList();
      result.push(`<p>${inline(trimmed)}</p>`);
    }
    closeList();
    let output = result.join("");
    codeBlocks.forEach((block, index) => {
      output = output.replace(`@@CODE${index}@@`, block).replace(`@@THINK${index}@@`, block);
    });
    return output;
  }

  function requestPageProof(book, page) {
    if (!book || page < 1) return toast("No exact page source was attached to this citation.");
    EthioStudy.pageProof(book, page, makeId());
  }

  window.studioPrompt = kind => {
    const prompts = {
      quiz: "Using my selected textbook sources, create exactly 5 Ethiopian ESSLCE multiple-choice questions. Give four answer choices (A-D), then an answer key with brief explanations and exact [p.X] citations. If sources are insufficient, clearly say so; do not invent textbook facts.",
      guide: "Create a concise, well-structured study guide from my selected textbook sources. Include key concepts, definitions, a short review checklist, and exact [p.X] citations. State clearly if no suitable source passages are found.",
      visual: "Create a concise textbook-grounded explanation suitable for an HTML visual. Explain the main concept and include [p.X] citations."
    };
    if (kind === "visual") {
      $("#visualPromptDialog").classList.remove("hidden");
      $("#visualPromptInput").value = "";
      $("#visualPromptInput").focus();
    } else {
      showScreen("chat");
      $("#questionInput").value = prompts[kind];
      sendQuestion();
    }
  };

  function requestAgent(action) {
    $("#quickMenu").classList.add("hidden");
    if ($("#agentToggle").getAttribute("aria-pressed") !== "true") return toast("Turn Agentic Mode ON first. Each action still needs your approval.");
    const actions = {
      visual: ["Visual HTML", "Ask your selected AI model to create a standalone HTML visual. The preview runs in a sandboxed iframe."],
      youtube: ["Play YouTube", "This opens a YouTube search in the YouTube app or browser. Nothing opens until you approve."],
      files: ["Files workspace", "Open the app-private file workspace. File creation and deletion happen only after you approve."],
    };
    state.pendingAction = action;
    $("#approvalTitle").textContent = `Approve ${actions[action][0]}?`;
    $("#approvalDescription").textContent = actions[action][1];
    const needsInput = action === "visual" || action === "youtube";
    $("#approvalInputWrap").classList.toggle("hidden", !needsInput);
    $("#approvalInputLabel").textContent = action === "visual" ? "Describe the visual" : "YouTube search";
    $("#approvalInput").value = "";
    $("#approvalDialog").classList.remove("hidden");
  }
  window.requestAgent = requestAgent;
  window.generateVisual = () => {
    const promptText = $("#visualPromptInput").value.trim();
    if (!promptText) return toast("Describe the visual first.");
    $("#visualPromptDialog").classList.add("hidden");
    state.visualRequest = true;
    showScreen("chat");
    $("#questionInput").value = `Create a standalone HTML visual using inline CSS/JavaScript only. Do not load external scripts or images. Return one complete \`\`\`html code block. Explain this concept for an Ethiopian high-school student: ${promptText}. Use selected textbook context and show exact [p.X] citations in a caption.`;
    sendQuestion();
  };
  window.approveAgentAction = () => {
    const action = state.pendingAction;
    state.pendingAction = null;
    $("#approvalDialog").classList.add("hidden");
    if (action === "youtube") {
      const query = $("#approvalInput").value.trim();
      if (!query) return toast("Enter a search term first.");
      EthioStudy.confirmYouTubeSearch(query);
    } else if (action === "files") {
      showScreen("studio");
      $("#filesPanel").classList.remove("hidden");
      refreshWorkspaceFiles();
    } else if (action === "visual") {
      const description = $("#approvalInput").value.trim();
      if (!description) return toast("Describe the visual you want.");
      state.visualRequest = true;
      showScreen("chat");
      $("#questionInput").value = `Create a standalone HTML visual for a high-school student about: ${description}. Return one complete \`\`\`html code block using only inline CSS/JavaScript and no external resources. Ground claims in selected textbook sources and show exact [p.X] citations.`;
      sendQuestion();
    }
  };

  function showVisualFromResponse(response) {
    const match = response.match(/```html\s*([\s\S]*?)```/i) || response.match(/```(?:htm|xml)\s*([\s\S]*?)```/i);
    const raw = match ? match[1] : `<main style="font:16px system-ui;padding:20px"><h2>Visual not generated</h2><p>The model did not return a complete HTML code block. You can try again with a more specific request.</p><pre style="white-space:pre-wrap">${escapeHtml(response)}</pre></main>`;
    showVisual(raw, match ? "AI-generated visual" : "Visual response");
    showScreen("studio");
  }
  function showVisual(html, title) {
    state.selectedVisualHtml = html;
    $("#visualTitle").textContent = title;
    $("#visualCode").value = html;
    $("#visualPanel").classList.remove("hidden");
    updateVisualFrame();
  }
  function updateVisualFrame() {
    const frame = $("#visualFrame");
    if (!frame) return;
    const code = state.selectedVisualHtml || `<main style="font:16px system-ui;padding:20px;color:#333"><h2>Your visual will appear here</h2><p>Generate a Visual from the Studio or Agentic menu.</p></main>`;
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">`;
    frame.srcdoc = code.includes("<head") ? code.replace(/<head([^>]*)>/i, `<head$1>${csp}`) : `<!doctype html><html><head>${csp}<meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${code}</body></html>`;
  }
  window.closeVisual = () => $("#visualPanel").classList.add("hidden");
  window.fullscreenVisual = () => {
    const frame = $("#visualFrame");
    if (frame.classList.contains("hidden")) {
      $("#visualCode").classList.add("hidden");
      frame.classList.remove("hidden");
    }
    if (frame.requestFullscreen) frame.requestFullscreen().catch(() => toast("Fullscreen is unavailable in this WebView."));
    else toast("Fullscreen is unavailable in this WebView.");
  };
  window.toggleVisualCode = () => {
    $("#visualCode").classList.toggle("hidden");
    $("#visualFrame").classList.toggle("hidden");
  };
  window.copyVisual = () => copyText($("#visualCode").value);
  window.pinVisual = () => EthioStudy.saveNote($("#visualTitle").textContent, $("#visualCode").value);

  window.exportNotes = () => {
    const sections = state.notes.map(note => `## ${note.title}\n\n${note.content}`).join("\n\n---\n\n");
    const chats = $$(".message", $("#chatMessages")).map(card => {
      const role = card.classList.contains("user") ? "Question" : card.classList.contains("assistant") ? "Hakim" : "Study desk";
      return `### ${role}\n\n${$(".message-content", card)?.innerText || ""}`;
    }).join("\n\n");
    const markdown = `# EthioStudy Pro · Study Notes\n\n${sections}${chats ? `\n\n## Recent Chat\n\n${chats}` : ""}\n`;
    EthioStudy.exportMarkdown("EthioStudy-Notes", markdown);
  };

  function showCalculator() {
    $("#calculatorDialog").classList.remove("hidden");
    $("#quickMenu").classList.add("hidden");
  }
  window.showCalculator = showCalculator;
  const CALC_KEYS = [
    ["sin", "function"], ["cos", "function"], ["tan", "function"], ["asin", "function"], ["acos", "function"],
    ["atan", "function"], ["log", "function"], ["ln", "function"], ["√", "function"], ["xʸ", "operator"],
    ["(", "operator"], [")", "operator"], ["π", "function"], ["e", "function"], ["n!", "function"],
    ["7", ""], ["8", ""], ["9", ""], ["÷", "operator"], ["%","operator"],
    ["4", ""], ["5", ""], ["6", ""], ["×", "operator"], ["x²", "operator"],
    ["1", ""], ["2", ""], ["3", ""], ["−", "operator"], ["+", "operator"],
    ["0", ""], [".", ""], ["±", "operator"], ["=", "function"], ["Ans", "function"]
  ];
  function renderCalculatorKeys() {
    $("#calcKeys").innerHTML = CALC_KEYS.map(([label, type]) => `<button class="${type}" onclick="calcPress('${label}')">${label}</button>`).join("");
  }
  window.calcPress = label => {
    const funcs = {sin: "sin(", cos: "cos(", tan: "tan(", asin: "asin(", acos: "acos(", atan: "atan(", log: "log(", ln: "ln(", "√": "sqrt(", "π": "pi", "e": "e"};
    if (label === "=") {
      try {
        const value = new CalculatorParser(state.calcExpression, state.degrees).parse();
        if (!Number.isFinite(value)) throw new Error("Result is not finite.");
        state.calcExpression = Number(value.toPrecision(12)).toString();
        $("#calcError").textContent = "";
      } catch (error) {
        $("#calcError").textContent = error.message || "Invalid expression.";
      }
    } else if (label === "Ans") {
      if ($("#calcDisplay").dataset.answer) state.calcExpression += $("#calcDisplay").dataset.answer;
    } else if (label === "x²") state.calcExpression += "^2";
    else if (label === "xʸ") state.calcExpression += "^";
    else if (label === "÷") state.calcExpression += "/";
    else if (label === "×") state.calcExpression += "*";
    else if (label === "−") state.calcExpression += "-";
    else if (label === "n!") state.calcExpression += "!";
    else if (label === "±") state.calcExpression = state.calcExpression.startsWith("-") ? state.calcExpression.slice(1) : `-(${state.calcExpression || "0"})`;
    else state.calcExpression += funcs[label] || label;
    $("#calcDisplay").textContent = state.calcExpression || "0";
    if (label === "=") {
      $("#calcDisplay").dataset.answer = state.calcExpression;
      $("#calcDisplay").textContent = state.calcExpression;
    }
  };
  window.toggleAngle = () => {
    state.degrees = !state.degrees;
    $("#angleToggle").textContent = state.degrees ? "DEG" : "RAD";
  };
  window.clearCalc = () => { state.calcExpression = ""; $("#calcDisplay").textContent = "0"; $("#calcError").textContent = ""; };
  window.backspaceCalc = () => { state.calcExpression = state.calcExpression.slice(0, -1); $("#calcDisplay").textContent = state.calcExpression || "0"; };

  class CalculatorParser {
    constructor(source, degrees) {
      this.tokens = source.match(/\d+(?:\.\d*)?(?:e[+-]?\d+)?|(?:\.\d+)|[A-Za-z]+|[()+\-*/^%!]/gi) || [];
      this.source = source.replace(/\s/g, "");
      this.index = 0;
      this.degrees = degrees;
      if (!this.source || this.tokens.join("") !== this.source.replace(/π/g, "pi").replace(/√/g, "sqrt")) {
        if (this.source.includes("π") || this.source.includes("√")) this.tokens = source.replace(/π/g, "pi").replace(/√/g, "sqrt").match(/\d+(?:\.\d*)?(?:e[+-]?\d+)?|(?:\.\d+)|[A-Za-z]+|[()+\-*/^%!]/gi) || [];
        else throw new Error("Check the expression.");
      }
    }
    parse() { const value = this.expression(); if (this.index !== this.tokens.length) throw new Error("Unexpected input."); return value; }
    expression() { let value = this.term(); while (this.peek() === "+" || this.peek() === "-") { const op = this.take(); const right = this.term(); value = op === "+" ? value + right : value - right; } return value; }
    term() { let value = this.unary(); while (["*", "/"].includes(this.peek())) { const op = this.take(); const right = this.unary(); if (op === "/" && right === 0) throw new Error("Cannot divide by zero."); value = op === "*" ? value * right : value / right; } return value; }
    unary() { if (this.peek() === "+") { this.take(); return this.unary(); } if (this.peek() === "-") { this.take(); return -this.unary(); } return this.power(); }
    power() { let value = this.postfix(); if (this.peek() === "^") { this.take(); value = Math.pow(value, this.unary()); } return value; }
    postfix() { let value = this.primary(); while (this.peek() === "!" || this.peek() === "%") { const op = this.take(); if (op === "%") value /= 100; else { if (value < 0 || value > 170 || !Number.isInteger(value)) throw new Error("Factorial needs a whole number from 0 to 170."); let result = 1; for (let i = 2; i <= value; i++) result *= i; value = result; } } return value; }
    primary() {
      const token = this.take();
      if (token === undefined) throw new Error("A value is missing.");
      if (token === "(") { const value = this.expression(); if (this.take() !== ")") throw new Error("Add a closing parenthesis."); return value; }
      const value = Number(token);
      if (Number.isFinite(value) && token !== "") return value;
      if (/^pi$/i.test(token)) return Math.PI;
      if (/^e$/i.test(token)) return Math.E;
      const name = token.toLowerCase();
      if (["sin", "cos", "tan", "asin", "acos", "atan", "log", "ln", "sqrt"].includes(name)) {
        const argument = this.peek() === "(" ? (this.take(), this.expressionAfterFunction()) : this.primary();
        const radians = this.degrees ? argument * Math.PI / 180 : argument;
        if (["sin", "cos", "tan"].includes(name)) return Math[name](radians);
        if (name === "asin" || name === "acos" || name === "atan") {
          const result = Math[name](argument);
          return this.degrees ? result * 180 / Math.PI : result;
        }
        if (name === "log") { if (argument <= 0) throw new Error("Logarithms require a value above zero."); return Math.log10(argument); }
        if (name === "ln") { if (argument <= 0) throw new Error("Logarithms require a value above zero."); return Math.log(argument); }
        if (argument < 0) throw new Error("Square roots require a value of zero or more.");
        return Math.sqrt(argument);
      }
      throw new Error(`Unknown value: ${token}`);
    }
    expressionAfterFunction() { const value = this.expression(); if (this.take() !== ")") throw new Error("Add a closing parenthesis."); return value; }
    peek() { return this.tokens[this.index]; }
    take() { return this.tokens[this.index++]; }
  }

  function button(label, action) {
    const item = document.createElement("button");
    item.type = "button";
    item.textContent = label;
    item.addEventListener("click", action);
    return item;
  }
  function makeId() { return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }
  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
    const gb = value / 1024 ** 3;
    return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(value / 1024 ** 2).toFixed(0)} MB`;
  }
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  }
  function escapeAttr(value) { return escapeHtml(value); }
  function toast(message) {
    const box = $("#toast");
    box.textContent = message;
    box.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => box.classList.remove("show"), 2800);
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(String(text));
      else {
        const area = document.createElement("textarea");
        area.value = String(text); document.body.appendChild(area); area.select();
        if (!document.execCommand("copy")) throw new Error("Clipboard unavailable.");
        area.remove();
      }
      toast("Copied to clipboard.");
    } catch (_) { toast("Could not copy this text."); }
  }
  window.copyText = copyText;
})();
