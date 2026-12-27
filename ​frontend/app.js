const state = {
  file: null,
  uploadId: null,
  jobId: null,
  pollTimer: null,
  subtitlesText: "",
  showSubs: true,
  history: JSON.parse(localStorage.getItem("ks_history") || "[]")
};

const $ = (id) => document.getElementById(id);
const apiBase = () => ($("backendUrl").value || localStorage.getItem("ks_backend") || "http://127.0.0.1:8000").replace(/\/+$/, "");

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $("tab-" + btn.dataset.tab).classList.add("active");
  });
});

// Save backend URL
$("backendUrl").value = localStorage.getItem("ks_backend") || "http://127.0.0.1:8000";
$("backendUrl").addEventListener("change", () => {
  localStorage.setItem("ks_backend", $("backendUrl").value.trim());
});

// Format helpers
const fmtSize = (bytes) => {
  if (!bytes) return "-";
  const gb = bytes / (1024 ** 3);
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
};
const fmtTime = (sec) => {
  if (!Number.isFinite(sec)) return "-";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
};

// Video preview & chunked upload
$("videoInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  state.file = file;
  $("fileSize").textContent = fmtSize(file.size);
  const url = URL.createObjectURL(file);
  $("previewVideo").src = url;
  $("mainVideo").src = url;
  $("dlOrigVideo").href = url;

  $("previewVideo").onloadedmetadata = () => {
    $("fileDuration").textContent = fmtTime($("previewVideo").duration);
  };

  await uploadFileInChunks(file);
});

async function uploadFileInChunks(file) {
  const chunkSize = 10 * 1024 * 1024; // 10MB
  const totalChunks = Math.ceil(file.size / chunkSize);
  const uploadId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  state.uploadId = uploadId;

  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const blob = file.slice(start, end);
    const fd = new FormData();
    fd.append("upload_id", uploadId);
    fd.append("index", String(i));
    fd.append("total", String(totalChunks));
    fd.append("filename", file.name);
    fd.append("chunk", blob);

    const res = await fetch(`${apiBase()}/api/upload/chunk`, { method: "POST", body: fd });
    if (!res.ok) {
      $("uploadStatus").textContent = `បរាជ័យ Upload Chunk ${i + 1}/${totalChunks} (ពិនិត្យ Backend URL)`;
      return;
    }
    const pct = Math.round(((i + 1) / totalChunks) * 100);
    $("uploadBar").style.width = `${pct}%`;
    $("uploadStatus").textContent = `កំពុង Upload: ${pct}% (${i + 1}/${totalChunks})`;
  }
  $("uploadStatus").textContent = "Upload រួចរាល់ ១០០%!";
}

// API Manager (10 slots — stored on Backend)
function renderApiSlots() {
  const wrap = $("apiSlots");
  wrap.innerHTML = "";
  for (let i = 1; i <= 10; i++) {
    const slotId = `API_KEY_${i}`;
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="row" style="margin:0 0 8px 0;justify-content:space-between;">
        <strong>API KEY ${i}</strong>
        <span class="badge" id="status-${slotId}">NOT SET</span>
      </div>
      <select id="provider-${slotId}" style="margin-bottom:8px;">
        <option value="gemini_free">Gemini API (Free Tier - ពិនិត្យ quota)</option>
        <option value="groq_free">Groq API (Free Tier - ពិនិត្យ quota)</option>
        <option value="hf_free">Hugging Face Inference (Free Tier)</option>
        <option value="libretranslate">LibreTranslate / Self-hosted Open Source</option>
      </select>
      <input type="password" id="key-${slotId}" placeholder="បញ្ចូល API Key (រក្សានៅ Backend)" style="margin-bottom:8px;" />
      <div class="row" style="margin:0;">
        <button class="btn" onclick="saveKey('${slotId}')">Save/Edit</button>
        <button class="btn ghost" onclick="testKey('${slotId}')">Test</button>
        <button class="btn danger" onclick="deleteKey('${slotId}')">Delete</button>
        <label style="width:auto;"><input type="radio" name="activeKey" value="${slotId}" onchange="selectKey('${slotId}')" /> ប្រើ Key នេះ</label>
      </div>
    `;
    wrap.appendChild(card);
  }
  refreshKeysStatus();
}

async function refreshKeysStatus() {
  try {
    const res = await fetch(`${apiBase()}/api/keys`);
    if (!res.ok) return;
    const data = await res.json();
    (data.slots || []).forEach((s) => {
      const el = $(`status-${s.slot_id}`);
      if (el) {
        el.textContent = s.has_key ? (s.active ? "ACTIVE" : "SAVED") : "EMPTY";
        el.className = "badge " + (s.has_key ? "ok" : "warn");
      }
      const prov = $(`provider-${s.slot_id}`);
      if (prov && s.provider) prov.value = s.provider;
      const radio = document.querySelector(`input[name="activeKey"][value="${s.slot_id}"]`);
      if (radio && s.active) radio.checked = true;
    });
  } catch (_) {}
}

window.saveKey = async (slotId) => {
  const provider = $(`provider-${slotId}`).value;
  const api_key = $(`key-${slotId}`).value.trim();
  if (!api_key) return alert("សូមបញ្ចូល API Key");
  const res = await fetch(`${apiBase()}/api/keys/${slotId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, api_key })
  });
  $(`key-${slotId}`).value = "";
  alert(res.ok ? `រក្សាទុក ${slotId} នៅ Backend រួចរាល់` : "មិនអាចរក្សាទុកបានទេ");
  refreshKeysStatus();
};

window.deleteKey = async (slotId) => {
  await fetch(`${apiBase()}/api/keys/${slotId}`, { method: "DELETE" });
  refreshKeysStatus();
};

window.testKey = async (slotId) => {
  const res = await fetch(`${apiBase()}/api/keys/${slotId}/test`, { method: "POST" });
  const data = await res.json().catch(() => ({}));
  alert(`${slotId}: ${data.message || (res.ok ? "OK" : "FAILED")}`);
  refreshKeysStatus();
};

window.selectKey = async (slotId) => {
  await fetch(`${apiBase()}/api/keys/active`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slot_id: slotId })
  });
  refreshKeysStatus();
};

// Long video job controls
$("btnStartJob").addEventListener("click", async () => {
  if (!state.uploadId) return alert("សូម Upload វីដេអូជាមុនសិន");
  const res = await fetch(`${apiBase()}/api/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      upload_id: state.uploadId,
      source_lang: $("sourceLang").value,
      chunk_seconds: Number($("chunkSeconds").value || 300)
    })
  });
  const data = await res.json();
  state.jobId = data.job_id;
  saveHistory(state.jobId, state.file?.name || "video");
  startPolling();
});

$("btnPause").addEventListener("click", () => state.jobId && fetch(`${apiBase()}/api/jobs/${state.jobId}/pause`, { method: "POST" }));
$("btnResume").addEventListener("click", () => {
  if (!state.jobId) return;
  fetch(`${apiBase()}/api/jobs/${state.jobId}/resume`, { method: "POST" });
  startPolling();
});
$("btnCancel").addEventListener("click", () => state.jobId && fetch(`${apiBase()}/api/jobs/${state.jobId}/cancel`, { method: "POST" }));

function startPolling() {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    if (!state.jobId) return;
    const res = await fetch(`${apiBase()}/api/jobs/${state.jobId}`);
    if (!res.ok) return;
    const job = await res.json();
    const pct = job.progress || 0;
    $("jobBar").style.width = `${pct}%`;
    $("jobState").textContent = job.status;
    $("jobStatus").textContent = `${pct}% — ${job.message || job.status}`;

    if (job.srt_text) {
      state.subtitlesText = job.srt_text;
      $("subtitleEditor").value = job.srt_text;
    }
    if (job.output_video_url) {
      $("mainVideo").src = `${apiBase()}${job.output_video_url}`;
      $("dlKhVideo").href = `${apiBase()}${job.output_video_url}`;
    }
    if (job.output_audio_url) {
      $("khAudio").src = `${apiBase()}${job.output_audio_url}`;
      $("dlKhAudio").href = `${apiBase()}${job.output_audio_url}`;
    }
    if (["COMPLETED", "CANCELLED", "FAILED"].includes(job.status)) {
      clearInterval(state.pollTimer);
    }
  }, 2500);
}

// Subtitle save & exports
$("btnSaveSubs").addEventListener("click", async () => {
  state.subtitlesText = $("subtitleEditor").value;
  $("subOverlay").style.color = $("subColor").value;
  $("subOverlay").style.fontSize = `${$("subSize").value}px`;
  if (state.jobId) {
    await fetch(`${apiBase()}/api/jobs/${state.jobId}/subtitles`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ srt_text: state.subtitlesText })
    });
  }
  alert("រក្សាទុក Subtitle រួចរាល់");
});

const downloadBlob = (content, filename, mime) => {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
};
$("dlSrt").onclick = () => downloadBlob($("subtitleEditor").value || "", "khmer_story.srt", "text/plain;charset=utf-8");
$("dlVtt").onclick = () => {
  const vtt = "WEBVTT\n\n" + ($("subtitleEditor").value || "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  downloadBlob(vtt, "khmer_story.vtt", "text/vtt;charset=utf-8");
};
$("dlTxt").onclick = () => {
  const txt = ($("subtitleEditor").value || "").replace(/^\d+\s*$/gm, "").replace(/\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/g, "").replace(/\n{2,}/g, "\n").trim();
  downloadBlob(txt, "khmer_story.txt", "text/plain;charset=utf-8");
};

// Video & Audio players
$("vPlay").onclick = () => $("mainVideo").play();
$("vPause").onclick = () => $("mainVideo").pause();
$("vStop").onclick = () => { $("mainVideo").pause(); $("mainVideo").currentTime = 0; };
$("vReplay").onclick = () => { $("mainVideo").currentTime = 0; $("mainVideo").play(); };
$("vFullscreen").onclick = () => $("mainVideo").requestFullscreen?.();
$("vToggleSub").onclick = () => {
  state.showSubs = !state.showSubs;
  $("subOverlay").style.display = state.showSubs ? "block" : "none";
};

$("aPlay").onclick = () => $("khAudio").play();
$("aPause").onclick = () => $("khAudio").pause();
$("aStop").onclick = () => { $("khAudio").pause(); $("khAudio").currentTime = 0; };
$("aReplay").onclick = () => { $("khAudio").currentTime = 0; $("khAudio").play(); };

function saveHistory(jobId, name) {
  state.history.unshift({ jobId, name, time: new Date().toLocaleString() });
  state.history = state.history.slice(0, 30);
  localStorage.setItem("ks_history", JSON.stringify(state.history));
  renderHistory();
}

function renderHistory() {
  $("historyList").innerHTML = state.history.map((h) => `
    <div class="card">
      <strong>${h.name}</strong><br/>
      <small>Job: ${h.jobId}</small><br/>
      <small>${h.time}</small>
    </div>
  `).join("") || "<p>មិនទាន់មានប្រវត្តិទេ។</p>";
}

renderApiSlots();
renderHistory();

