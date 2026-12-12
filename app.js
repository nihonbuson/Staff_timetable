/* ============================================================
   香盤表メーカー (Staff Timetable)
   カンファレンス運営スタッフの香盤表を作成する静的Webアプリ。
   - 6タブ構成: メンバー / 役割 / タイムテーブル / 担当 / 準備物 / 表示
   - データは localStorage に自動保存
   - Excel / CSV / JSON エクスポート、JSON インポート、印刷に対応
   ============================================================ */

(() => {
  "use strict";

  const STORAGE_KEY = "kouban:v1";

  // 役割の自動カラーパレット（淡色）
  const PALETTE = [
    "#dbeafe", "#dcfce7", "#fef3c7", "#ede9fe", "#fce7f3",
    "#ffedd5", "#cffafe", "#fee2e2", "#e0e7ff", "#d1fae5",
  ];

  const el = (id) => document.getElementById(id);
  const uid = (p = "id") => p + "-" + Math.random().toString(36).slice(2, 9);

  // ============================================================
  // 状態 / 永続化
  // ============================================================
  function defaultState() {
    return {
      meta: { title: "", day1Date: "", day2Date: "" },
      members: [],
      roles: [],
      sessions: [],
      // assignments[sessionId][memberId] = [ { roleId, start, end } ]
      //   start/end が空 = セッションの時間帯全体を担当（デフォルト）
      //   時間帯を分ける場合のみ start/end を設定する
      assignments: {},
      // prep[sessionId] = [ { name, offset } ]  （準備物：名前＋セッション開始からの分数。null = 未設定）
      prep: {},
      // notes[sessionId] = [ { name, time } ]  （備考：内容＋単一時刻）
      notes: {},
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const p = JSON.parse(raw);
      return migratePrep(Object.assign(defaultState(), p));
    } catch (e) {
      console.warn("保存データの読み込みに失敗。初期化します。", e);
      return defaultState();
    }
  }

  // 旧形式の準備物 { name, time } を { name, offset } に変換する。
  // 開始前の時刻はマイナスの分数になる。換算できないものは time のまま残す。
  function migratePrep(st) {
    st.sessions.forEach((s) => {
      const start = toMin(s.start);
      (st.prep?.[s.id] || []).forEach((it) => {
        if (it.offset !== undefined) return;
        const t = toMin(it.time);
        if (start === null || t === null) return;
        it.offset = t - start;
        delete it.time;
      });
    });
    return st;
  }

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  let state = loadState();

  // ============================================================
  // 参照ヘルパー
  // ============================================================
  const getRole = (id) => state.roles.find((r) => r.id === id);
  const getMember = (id) => state.members.find((m) => m.id === id);

  function sortedSessions() {
    return [...state.sessions].sort((a, b) => {
      if (a.day !== b.day) return a.day - b.day;
      return (a.start || "").localeCompare(b.start || "");
    });
  }

  function getAssignment(sessionId, memberId) {
    return state.assignments?.[sessionId]?.[memberId] || [];
  }

  function setAssignment(sessionId, memberId, segments) {
    if (!state.assignments[sessionId]) state.assignments[sessionId] = {};
    if (segments && segments.length) {
      state.assignments[sessionId][memberId] = segments;
    } else {
      delete state.assignments[sessionId][memberId];
      if (Object.keys(state.assignments[sessionId]).length === 0) {
        delete state.assignments[sessionId];
      }
    }
    save();
  }

  function fmtTime(t) { return t || ""; }
  function timeRange(s, e) { return `${fmtTime(s)}–${fmtTime(e)}`; }

  // 担当の実際の時間帯。start/end が空ならセッションの時刻で補う（＝セッション全体を担当）。
  function segRange(session, seg) {
    return { start: seg.start || session.start || "", end: seg.end || session.end || "" };
  }
  // 担当がセッション全体をカバーしているか（時間帯を表示する必要がないか）
  function coversWholeSession(session, seg) {
    const r = segRange(session, seg);
    return r.start === (session.start || "") && r.end === (session.end || "");
  }

  function getPrep(sessionId) { return state.prep?.[sessionId] || []; }
  // 準備物を、分数から換算した時刻つき（{ name, time }）で返す。表示・エクスポート用。
  function getTimedPrep(session) {
    return getPrep(session.id).map((it) => ({ name: it.name, time: prepTime(session, it) }));
  }
  function prepTime(session, it) {
    const start = toMin(session.start);
    if (it.offset == null) return it.time || "";
    return start === null ? "" : minToTime(start + it.offset);
  }
  function setPrep(sessionId, items) {
    if (items && items.length) state.prep[sessionId] = items;
    else delete state.prep[sessionId];
    save();
  }
  function getNotes(sessionId) { return state.notes?.[sessionId] || []; }
  function setNotes(sessionId, items) {
    if (items && items.length) state.notes[sessionId] = items;
    else delete state.notes[sessionId];
    save();
  }
  function sortedPrep(items) {
    return [...items].sort((a, b) => (toMin(a.time) ?? 0) - (toMin(b.time) ?? 0));
  }

  // "HH:MM" → 分。形式不正なら null
  function toMin(t) {
    const m = String(t || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  // 担当（役割の時間帯）のバリデーション。問題があればエラーメッセージ、無ければ null。
  // segs はいずれも roleId が設定済みの想定。
  function validateSegments(session, segs) {
    const ss = toMin(session.start);
    const se = toMin(session.end);
    const items = segs.map((s) => ({
      name: (getRole(s.roleId) || {}).name || "(無名の役割)",
      start: s.start, end: s.end,
      a: toMin(s.start), b: toMin(s.end),
    }));

    for (const it of items) {
      if (it.a === null || it.b === null) {
        return `「${it.name}」の開始時刻・終了時刻を入力してください。`;
      }
      if (it.b <= it.a) {
        return `「${it.name}」の終了時刻(${it.end})は開始時刻(${it.start})より後にしてください。`;
      }
      if (ss !== null && it.a < ss) {
        return `「${it.name}」の開始時刻(${it.start})は、セッションの開始時刻(${session.start})以降にしてください。`;
      }
      if (se !== null && it.b > se) {
        return `「${it.name}」の終了時刻(${it.end})は、セッションの終了時刻(${session.end})以前にしてください。`;
      }
    }

    // 時間帯の重複チェック（隣接＝前の終了と次の開始が同じ、は重複ではない）
    const sorted = [...items].sort((x, y) => x.a - y.a);
    for (let k = 1; k < sorted.length; k++) {
      if (sorted[k].a < sorted[k - 1].b) {
        return `役割の時間帯が重複しています：「${sorted[k - 1].name}」(${timeRange(sorted[k - 1].start, sorted[k - 1].end)})` +
          ` と 「${sorted[k].name}」(${timeRange(sorted[k].start, sorted[k].end)})`;
      }
    }
    return null;
  }

  // ============================================================
  // タブ
  // ============================================================
  function initTabs() {
    el("tabs").addEventListener("click", (e) => {
      const btn = e.target.closest(".tab");
      if (!btn) return;
      const tab = btn.dataset.tab;
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === btn));
      document.querySelectorAll(".panel").forEach((p) => {
        p.hidden = p.id !== "panel-" + tab;
      });
      renderAll();
    });
  }

  // ============================================================
  // ① メンバー設定
  // ============================================================
  function renderMembers() {
    const list = el("memberList");
    list.innerHTML = "";
    if (state.members.length === 0) {
      list.innerHTML = '<p class="empty-hint">メンバーがまだいません。「＋ メンバー追加」で登録してください。</p>';
      return;
    }
    state.members.forEach((m, i) => {
      const row = document.createElement("div");
      row.className = "row-item";
      row.innerHTML = `
        <span class="idx">${i + 1}</span>
        <input type="text" value="" placeholder="氏名" />
        <button class="icon-btn" data-act="up" title="上へ" ${i === 0 ? "disabled" : ""}>↑</button>
        <button class="icon-btn" data-act="down" title="下へ" ${i === state.members.length - 1 ? "disabled" : ""}>↓</button>
        <button class="icon-btn danger" data-act="del" title="削除">✕</button>`;
      const input = row.querySelector("input");
      input.value = m.name;
      input.addEventListener("input", () => { m.name = input.value; save(); });
      row.querySelector('[data-act="up"]').addEventListener("click", () => moveMember(i, -1));
      row.querySelector('[data-act="down"]').addEventListener("click", () => moveMember(i, 1));
      row.querySelector('[data-act="del"]').addEventListener("click", () => removeMember(m));
      list.appendChild(row);
    });
  }

  function moveMember(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= state.members.length) return;
    [state.members[i], state.members[j]] = [state.members[j], state.members[i]];
    save();
    renderMembers();
  }

  function removeMember(m) {
    if (!confirm(`「${m.name || "(無名)"}」を削除しますか？\nこのメンバーの担当データも削除されます。`)) return;
    state.members = state.members.filter((x) => x.id !== m.id);
    Object.values(state.assignments).forEach((sess) => delete sess[m.id]);
    save();
    renderAll();
  }

  // ============================================================
  // ② 役割設定
  // ============================================================
  function renderRoles() {
    const list = el("roleList");
    list.innerHTML = "";
    if (state.roles.length === 0) {
      list.innerHTML = '<p class="empty-hint">役割がまだありません。「＋ 役割追加」で登録してください。</p>';
      return;
    }
    state.roles.forEach((r, i) => {
      const row = document.createElement("div");
      row.className = "row-item";
      row.innerHTML = `
        <span class="idx">${i + 1}</span>
        <input type="text" placeholder="役割名（例: 司会）" />
        <input type="color" title="表示色" />
        <button class="icon-btn danger" data-act="del" title="削除">✕</button>`;
      const [nameInput, colorInput] = row.querySelectorAll("input");
      nameInput.value = r.name;
      colorInput.value = r.color;
      nameInput.addEventListener("input", () => { r.name = nameInput.value; save(); });
      colorInput.addEventListener("input", () => { r.color = colorInput.value; save(); });
      row.querySelector('[data-act="del"]').addEventListener("click", () => removeRole(r));
      list.appendChild(row);
    });
  }

  function removeRole(r) {
    if (!confirm(`役割「${r.name || "(無名)"}」を削除しますか？\nこの役割を使っている担当からも取り除かれます。`)) return;
    state.roles = state.roles.filter((x) => x.id !== r.id);
    Object.values(state.assignments).forEach((sess) => {
      Object.keys(sess).forEach((mid) => {
        sess[mid] = sess[mid].filter((seg) => seg.roleId !== r.id);
        if (sess[mid].length === 0) delete sess[mid];
      });
    });
    save();
    renderAll();
  }

  // ============================================================
  // ③ タイムテーブル設定
  // ============================================================
  // 各日の最後以外のセッションは、終了時刻＝次のセッションの開始時刻に揃える。
  // 最後のセッションは終了時刻が空・開始以前なら開始＋30分を補う。
  function syncSessionEnds() {
    let changed = false;
    const days = [...new Set(state.sessions.map((s) => s.day))];
    days.forEach((day) => {
      const ds = sortedSessions().filter((s) => s.day === day);
      ds.forEach((s, i) => {
        const next = ds[i + 1];
        if (next) {
          const end = next.start || "";
          if (s.end !== end) { s.end = end; changed = true; }
        } else {
          const a = toMin(s.start), b = toMin(s.end);
          if (a != null && (b == null || b <= a)) { s.end = minToTime(a + INSERT_DURATION); changed = true; }
        }
      });
    });
    if (changed) save();
  }

  function renderSessions() {
    syncSessionEnds();
    el("confTitle").value = state.meta.title || "";
    el("day1Date").value = state.meta.day1Date || "";
    el("day2Date").value = state.meta.day2Date || "";

    const wrap = el("sessionList");
    wrap.innerHTML = "";
    [1, 2].forEach((day) => {
      const group = document.createElement("div");
      group.className = "session-day-group";
      const dateLabel = day === 1 ? state.meta.day1Date : state.meta.day2Date;
      group.innerHTML = `<h3>Day${day}${dateLabel ? `（${dateLabel}）` : ""}</h3>`;
      const daySessions = sortedSessions().filter((s) => s.day === day);
      if (daySessions.length === 0) {
        const p = document.createElement("p");
        p.className = "empty-hint";
        p.textContent = "セッション未登録";
        group.appendChild(p);
      }
      // 先頭・各セッションの間・末尾に「ここに追加」ボタンを置く
      group.appendChild(insertSlot(day, null, daySessions[0] || null));
      daySessions.forEach((s, i) => {
        group.appendChild(sessionRow(s, i === daySessions.length - 1));
        group.appendChild(insertSlot(day, s, daySessions[i + 1] || null));
      });
      wrap.appendChild(group);
    });
  }

  // "HH:MM" 形式に整形（0:00〜23:59 に収める）
  function minToTime(m) {
    const v = Math.max(0, Math.min(23 * 60 + 59, m));
    return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
  }

  const INSERT_DURATION = 30; // 挿入するセッションの長さ（分）

  // prev と next の間に挿入するセッションの初期開始時刻（分）を決める。
  // 前のセッションの終了時刻から開始。先頭への挿入なら次のセッションの元の開始時刻から。
  function defaultSlotStart(prev, next) {
    const prevEnd = prev ? (toMin(prev.end) ?? (toMin(prev.start) != null ? toMin(prev.start) + 60 : null)) : null;
    if (prevEnd != null) return prevEnd;
    const nextStart = next ? toMin(next.start) : null;
    if (nextStart != null) return nextStart;
    return 9 * 60;
  }

  function insertSlot(day, prev, next) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "session-insert";
    btn.textContent = prev || next ? "＋ ここに追加" : "＋ セッション追加";
    btn.addEventListener("click", () => {
      const startMin = defaultSlotStart(prev, next);
      const s = {
        id: uid("s"), day, title: "",
        start: minToTime(startMin), end: minToTime(startMin + INSERT_DURATION),
      };
      // 次のセッションの開始時刻を30分遅らせる
      const nextStart = next ? toMin(next.start) : null;
      if (nextStart != null) next.start = minToTime(nextStart + INSERT_DURATION);
      // 開始時刻が同じ場合でも表示位置がずれないよう、next の直前に挿入する（ソートは安定）
      const idx = next ? state.sessions.indexOf(next) : -1;
      if (idx >= 0) state.sessions.splice(idx, 0, s);
      else state.sessions.push(s);
      save();
      renderSessions();
      const row = [...el("sessionList").querySelectorAll(".session-item")].find((r) => r._sid === s.id);
      row?.querySelector(".s-title").focus();
    });
    return btn;
  }

  // 開始時刻の入力確定後、表示上の並び順が実際に変わるときだけ再描画する。
  // （順番が変わらなければ再描画せず、編集中のフォーカスを保てる）
  function resortSessionsIfNeeded() {
    const domOrder = [...el("sessionList").querySelectorAll(".session-item")]
      .map((r) => r._sid).join(",");
    const sortedOrder = sortedSessions().map((x) => x.id).join(",");
    if (domOrder !== sortedOrder) renderSessions();
  }

  // 開始時刻の入力中に、画面上で直前にあるセッションの終了時刻を追従させる。
  // （並び順は blur 時に確定するため、ここでは DOM 上の直前の行を対象にする）
  function syncPrevRowEnd(row, start) {
    let p = row.previousElementSibling;
    while (p && !p.classList.contains("session-item")) p = p.previousElementSibling;
    if (!p) return;
    const prev = state.sessions.find((x) => x.id === p._sid);
    if (!prev) return;
    prev.end = start;
    p.querySelector(".s-end").value = start;
  }

  function sessionRow(s, isLast) {
    const row = document.createElement("div");
    row.className = "session-item";
    row._sid = s.id;
    row.innerHTML = `
      <label class="mini">日<select class="s-day">
        <option value="1">Day1</option><option value="2">Day2</option>
      </select></label>
      <input type="text" class="s-title" placeholder="セッション名（例: 基調講演）" />
      <label class="mini">開始<input type="time" class="s-start" /></label>
      <span class="s-sep">〜</span>
      <label class="mini">終了<input type="time" class="s-end" /></label>
      <button class="icon-btn danger" data-act="del" title="削除">✕</button>`;
    row.querySelector(".s-day").value = String(s.day);
    row.querySelector(".s-title").value = s.title || "";
    row.querySelector(".s-start").value = s.start || "";
    row.querySelector(".s-end").value = s.end || "";
    row.querySelector(".s-day").addEventListener("change", (e) => { s.day = Number(e.target.value); save(); renderSessions(); });
    row.querySelector(".s-title").addEventListener("input", (e) => { s.title = e.target.value; save(); });
    // 開始時刻: 入力中は値の保存のみ（並べ替えしない＝フォーカスを保持）。
    // 入力確定(blur)時に、並び順が変わる場合だけ再描画する。
    const startInput = row.querySelector(".s-start");
    startInput.addEventListener("input", () => {
      s.start = startInput.value;
      syncPrevRowEnd(row, s.start);
      save();
    });
    startInput.addEventListener("blur", resortSessionsIfNeeded);
    // 終了時刻: その日の最後のセッションのみ編集可。それ以外は次のセッションの開始時刻に連動。
    const endInput = row.querySelector(".s-end");
    if (isLast) {
      endInput.addEventListener("change", (e) => { s.end = e.target.value; save(); });
    } else {
      endInput.disabled = true;
      endInput.title = "次のセッションの開始時刻と連動します";
    }
    row.querySelector('[data-act="del"]').addEventListener("click", () => {
      if (!confirm("このセッションを削除しますか？担当・準備物・備考データも削除されます。")) return;
      state.sessions = state.sessions.filter((x) => x.id !== s.id);
      delete state.assignments[s.id];
      delete state.prep[s.id];
      delete state.notes[s.id];
      save();
      renderAll();
    });
    return row;
  }

  // ============================================================
  // ④ 担当設定
  // ============================================================
  function renderAssign() {
    const wrap = el("assignTableWrap");
    // 再描画（担当の保存など）でスクロール位置が先頭に戻らないよう保持する
    const { scrollTop, scrollLeft } = wrap;
    wrap.innerHTML = "";

    if (state.members.length === 0 || state.sessions.length === 0) {
      wrap.innerHTML = '<p class="empty-hint">先に「メンバー設定」と「タイムテーブル設定」を済ませてください。</p>';
      return;
    }

    const table = document.createElement("table");
    table.className = "grid";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    headRow.innerHTML = '<th class="time-col">セッション</th>';
    state.members.forEach((m) => {
      const th = document.createElement("th");
      th.textContent = m.name || "(無名)";
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    [1, 2].forEach((day) => {
      const daySessions = sortedSessions().filter((s) => s.day === day);
      if (daySessions.length === 0) return;
      const dr = document.createElement("tr");
      dr.className = "day-row";
      const dateLabel = day === 1 ? state.meta.day1Date : state.meta.day2Date;
      // 横スクロールしても「DayN」の文字が左端に残るよう、span を sticky にする
      dr.innerHTML = `<td colspan="${state.members.length + 1}"><span class="day-label">Day${day}${dateLabel ? `（${dateLabel}）` : ""}</span></td>`;
      tbody.appendChild(dr);

      daySessions.forEach((s) => {
        const tr = document.createElement("tr");
        const timeTd = document.createElement("td");
        timeTd.className = "time-col";
        timeTd.innerHTML = `<div class="s-name">${escapeHtml(s.title || "(無題)")}</div><div class="s-time">${timeRange(s.start, s.end)}</div>`;
        tr.appendChild(timeTd);

        state.members.forEach((m) => {
          const td = document.createElement("td");
          td.className = "assign-cell";
          renderCellContent(td, getAssignment(s.id, m.id), s);
          td.addEventListener("click", () => openAssignModal(s, m));
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    fitAssignTableHeight();
    wrap.scrollTop = scrollTop;
    wrap.scrollLeft = scrollLeft;
  }

  function renderCellContent(td, segments, session) {
    td.innerHTML = "";
    if (!segments.length) {
      td.classList.add("empty");
      td.textContent = "—";
      return;
    }
    td.classList.remove("empty");
    const stack = document.createElement("div");
    stack.className = "chip-stack";
    segments.forEach((seg) => {
      const role = getRole(seg.roleId);
      const chip = document.createElement("span");
      chip.className = "role-chip";
      if (role) chip.style.background = role.color;
      chip.textContent = role ? role.name : "(不明な役割)";
      // セッション全体を担当する場合は時間帯を表示しない
      if (!coversWholeSession(session, seg)) {
        const r = segRange(session, seg);
        const t = document.createElement("span");
        t.className = "seg-time";
        t.textContent = timeRange(r.start, r.end);
        chip.appendChild(t);
      }
      stack.appendChild(chip);
    });
    td.appendChild(stack);
  }

  // ---------- 担当編集モーダル ----------
  // デフォルトは「セッションの時間帯全体を1つの役割で担当」（時刻入力なし）。
  // 例外的に「時間帯を分けて設定」モードに切り替えると、行ごとに開始/終了時刻を指定できる。
  let modalCtx = null; // { session, member, split, segs }

  const emptySeg = () => ({ roleId: "", start: "", end: "" });

  function openAssignModal(session, member) {
    if (state.roles.length === 0) {
      alert("先に「役割設定」で役割を登録してください。");
      return;
    }
    const existing = getAssignment(session.id, member.id);
    // 複数行、またはセッションの一部だけを担当している場合は「時間帯を分ける」モードで開く
    const split = existing.length > 1 ||
      (existing.length === 1 && !coversWholeSession(session, existing[0]));
    const segs = split
      ? existing.map((s) => ({ ...s, ...segRange(session, s) }))
      : [{ roleId: existing[0] ? existing[0].roleId : "", start: "", end: "" }];
    modalCtx = { session, member, split, segs };

    el("assignModalTitle").textContent = `${member.name || "(無名)"} の担当`;
    el("assignModalSub").textContent = `${session.title || "(無題)"} ／ Day${session.day} ${timeRange(session.start, session.end)}`;
    renderSegments();
    el("assignModal").hidden = false;
  }

  function renderSegments() {
    if (!modalCtx) return;
    const { split, segs } = modalCtx;
    const list = el("segmentList");
    list.innerHTML = "";
    segs.forEach((seg, i) => list.appendChild(segmentRow(seg, i)));
    el("assignModeHint").textContent = split
      ? "時間帯ごとに役割と開始・終了時刻を設定してください。"
      : "セッションの時間帯全体を、選択した役割で担当します。";
    el("addSegment").textContent = split ? "＋ 役割を追加" : "＋ 時間帯を分けて役割を設定";
    el("unsplitSegments").hidden = !split;
  }

  function segmentRow(seg, i) {
    const { split, segs } = modalCtx;
    const row = document.createElement("div");
    row.className = "segment-row";
    const opts = state.roles.map((r) => `<option value="${r.id}">${escapeHtml(r.name || "(無名)")}</option>`).join("");
    row.innerHTML = `<select><option value="">役割を選択</option>${opts}</select>` + (split ? `
      <input type="time" class="seg-start" title="開始" />
      <span class="seg-dash">〜</span>
      <input type="time" class="seg-end" title="終了" />
      <button class="icon-btn danger" data-act="del" title="この行を削除">✕</button>` : "");
    const sel = row.querySelector("select");
    sel.value = seg.roleId || "";
    sel.addEventListener("change", () => { seg.roleId = sel.value; });
    if (!split) return row;

    const startI = row.querySelector(".seg-start");
    const endI = row.querySelector(".seg-end");
    startI.value = seg.start || "";
    endI.value = seg.end || "";
    startI.addEventListener("input", () => { seg.start = startI.value; });
    // 終了時刻は入力中（例: "09:05" → "09:50"）は値の保存のみ行い、
    // 入力欄を離れた時点で次の行の開始時刻へ反映する（入力途中の値を反映しない）。
    // 再描画するとフォーカスが外れるため、次の行の入力欄だけを書き換える。
    let endAtFocus = seg.end;
    endI.addEventListener("focus", () => { endAtFocus = seg.end; });
    endI.addEventListener("input", () => { seg.end = endI.value; });
    endI.addEventListener("blur", () => {
      const next = segs[i + 1];
      // 次の行の開始時刻が未入力、またはこの行の終了時刻と連動していた場合のみ補完する
      if (next && seg.end && (!next.start || next.start === endAtFocus)) {
        next.start = seg.end;
        const nextStartI = el("segmentList").children[i + 1]?.querySelector(".seg-start");
        if (nextStartI) nextStartI.value = seg.end;
      }
      endAtFocus = seg.end;
    });
    row.querySelector('[data-act="del"]').addEventListener("click", () => {
      segs.splice(i, 1);
      if (segs.length === 0) segs.push(emptySeg());
      renderSegments();
    });
    return row;
  }

  // 「時間帯を分けて設定」モードへ切り替え / 行を追加
  function addSegment() {
    if (!modalCtx) return;
    const { session, segs } = modalCtx;
    if (!modalCtx.split) {
      // 現在の役割を前半として残し、後半の行を追加する（区切り時刻はユーザーが入力）
      modalCtx.split = true;
      segs[0].start = session.start || "";
      segs[0].end = "";
      segs.push({ roleId: "", start: "", end: session.end || "" });
    } else {
      segs.push(emptySeg());
    }
    renderSegments();
  }

  // 「時間帯を分けない」に戻す（先頭の役割をセッション全体の担当にする）
  function unsplitSegments() {
    if (!modalCtx) return;
    const first = modalCtx.segs.find((s) => s.roleId);
    modalCtx.split = false;
    modalCtx.segs = [{ roleId: first ? first.roleId : "", start: "", end: "" }];
    renderSegments();
  }

  function closeAssignModal() {
    el("assignModal").hidden = true;
    modalCtx = null;
  }

  function saveAssign() {
    if (!modalCtx) return;
    const { session, member, split } = modalCtx;
    let segs = modalCtx.segs.filter((s) => s.roleId); // 役割未選択の行は無視
    if (!split) {
      // セッション全体を担当（時刻は持たない）
      segs = segs.slice(0, 1).map((s) => ({ roleId: s.roleId, start: "", end: "" }));
    } else {
      const err = validateSegments(session, segs);
      if (err) {
        alert(err);
        return; // モーダルは閉じず、修正を促す
      }
      segs = segs.map((s) => ({ roleId: s.roleId, start: s.start, end: s.end }));
      // 1行だけでセッション全体を覆っているなら、時間帯指定なし（デフォルト）として保存
      if (segs.length === 1 && coversWholeSession(session, segs[0])) {
        segs = [{ roleId: segs[0].roleId, start: "", end: "" }];
      }
    }
    setAssignment(session.id, member.id, segs);
    closeAssignModal();
    renderAll();
  }

  // ============================================================
  // ⑤ 準備物
  // ============================================================
  function prepCellContent(td, items) {
    td.innerHTML = "";
    if (!items.length) {
      td.classList.add("empty");
      td.textContent = "—";
      return;
    }
    td.classList.remove("empty");
    const stack = document.createElement("div");
    stack.className = "chip-stack";
    sortedPrep(items).forEach((it) => {
      const line = document.createElement("div");
      line.className = "prep-line";
      line.textContent = (it.time ? it.time + " " : "") + (it.name || "");
      stack.appendChild(line);
    });
    td.appendChild(stack);
  }

  // 準備物は「名前＋開始からの分数」、備考は「名前＋時刻」のリスト。kind で切り替える。
  const ITEM_KIND = {
    prep: { title: "準備物の設定", placeholder: "準備物名（例: マイク）", get: getPrep, timed: getTimedPrep, set: setPrep },
    notes: { title: "備考の設定", placeholder: "備考内容", get: getNotes, timed: (s) => getNotes(s.id), set: setNotes },
  };

  function renderPrep() {
    const wrap = el("prepTableWrap");
    wrap.innerHTML = "";
    if (state.sessions.length === 0) {
      wrap.innerHTML = '<p class="empty-hint">先に「タイムテーブル設定」を済ませてください。</p>';
      return;
    }
    const table = document.createElement("table");
    table.className = "grid";
    const thead = document.createElement("thead");
    thead.innerHTML = '<tr><th class="time-col">セッション</th><th>準備物</th><th>備考</th></tr>';
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    [1, 2].forEach((day) => {
      const daySessions = sortedSessions().filter((s) => s.day === day);
      if (daySessions.length === 0) return;
      const dr = document.createElement("tr");
      dr.className = "day-row";
      const dateLabel = day === 1 ? state.meta.day1Date : state.meta.day2Date;
      dr.innerHTML = `<td colspan="3">Day${day}${dateLabel ? `（${dateLabel}）` : ""}</td>`;
      tbody.appendChild(dr);

      daySessions.forEach((s) => {
        const tr = document.createElement("tr");
        const timeTd = document.createElement("td");
        timeTd.className = "time-col";
        timeTd.innerHTML = `<div class="s-name">${escapeHtml(s.title || "(無題)")}</div><div class="s-time">${timeRange(s.start, s.end)}</div>`;
        tr.appendChild(timeTd);

        ["prep", "notes"].forEach((kind) => {
          const td = document.createElement("td");
          td.className = "assign-cell";
          prepCellContent(td, ITEM_KIND[kind].timed(s));
          td.addEventListener("click", () => openItemModal(s, kind));
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  // ---------- 準備物・備考 編集モーダル（共通） ----------
  let itemCtx = null; // { session, kind }

  function openItemModal(session, kind) {
    itemCtx = { session, kind };
    const meta = ITEM_KIND[kind];
    el("prepModalTitle").textContent = meta.title;
    el("addPrep").textContent = kind === "notes" ? "＋ 備考を追加" : "＋ 準備物を追加";
    el("prepModalSub").textContent = `${session.title || "(無題)"} ／ Day${session.day} ${timeRange(session.start, session.end)}`;
    const existing = meta.get(session.id);
    const items = existing.length
      ? existing.map((x) => ({ ...x }))
      : [emptyItem()];
    renderItemRows(items);
    el("prepModal").hidden = false;
  }

  // 新しい行の初期値（どちらもセッション開始時点）
  function emptyItem() {
    const { session, kind } = itemCtx;
    return kind === "prep" ? { name: "", offset: 0 } : { name: "", time: session.start || "" };
  }

  function renderItemRows(items) {
    const list = el("prepList");
    list.innerHTML = "";
    items.forEach((it) => list.appendChild(itemRow(it, items)));
  }

  function itemRow(it, items) {
    const { session, kind } = itemCtx;
    const meta = ITEM_KIND[kind];
    const row = document.createElement("div");
    row.className = "segment-row";
    row.innerHTML = `
      <input type="text" class="prep-name" />
      ${kind === "prep"
        ? `<label class="prep-offset-label"><input type="number" class="prep-offset" step="1" title="セッション開始からの分数（開始前はマイナス）" />分後<span class="prep-at"></span></label>`
        : `<input type="time" class="prep-time" title="時刻" />`}
      <button class="icon-btn danger" data-act="del" title="この行を削除">✕</button>`;
    const name = row.querySelector(".prep-name");
    name.placeholder = meta.placeholder;
    name.value = it.name || "";
    name.addEventListener("input", () => { it.name = name.value; });
    if (kind === "prep") {
      const offset = row.querySelector(".prep-offset");
      const at = row.querySelector(".prep-at");
      const showTime = () => {
        const t = prepTime(session, it);
        at.textContent = t ? `（${t}）` : "";
      };
      offset.value = it.offset ?? "";
      showTime();
      // 初期値の「0」に続けて打って「300」等にならないよう、フォーカス時に全選択する
      // （クリックによるカーソル配置の後に選択するため、1フレーム遅らせる）
      offset.addEventListener("focus", () => requestAnimationFrame(() => offset.select()));
      offset.addEventListener("input", () => {
        it.offset = offset.value === "" ? null : Math.round(Number(offset.value));
        delete it.time;
        showTime();
      });
    } else {
      const time = row.querySelector(".prep-time");
      time.value = it.time || "";
      time.addEventListener("change", () => { it.time = time.value; });
    }
    row.querySelector('[data-act="del"]').addEventListener("click", () => {
      const idx = items.indexOf(it);
      if (idx >= 0) items.splice(idx, 1);
      if (items.length === 0) items.push(emptyItem());
      renderItemRows(items);
    });
    row._items = items;
    return row;
  }

  function currentItems() {
    const first = el("prepList").firstElementChild;
    return first ? first._items : [];
  }

  function closeItemModal() {
    el("prepModal").hidden = true;
    itemCtx = null;
  }

  function saveItem() {
    if (!itemCtx) return;
    const items = currentItems()
      .filter((x) => (x.name || "").trim())
      .map((x) => ({ ...x, name: x.name.trim() }));
    ITEM_KIND[itemCtx.kind].set(itemCtx.session.id, items);
    closeItemModal();
    renderAll();
  }

  // 準備物・備考をテキスト化（CSV/集約表示用）
  function prepToText(items) {
    return sortedPrep(items).map((it) => (it.time ? it.time + " " : "") + (it.name || "")).join(" / ");
  }

  // ============================================================
  // ⑥ 表示
  // ============================================================
  function renderDisplay() {
    const area = el("displayArea");
    area.innerHTML = "";

    if (state.meta.title) {
      const h = document.createElement("h2");
      h.className = "display-title";
      h.textContent = state.meta.title;
      area.appendChild(h);
    }

    // 凡例
    if (state.roles.length) {
      const legend = document.createElement("div");
      legend.className = "legend";
      state.roles.forEach((r) => {
        const item = document.createElement("span");
        item.className = "item";
        item.innerHTML = `<span class="swatch" style="background:${r.color}"></span>${escapeHtml(r.name || "(無名)")}`;
        legend.appendChild(item);
      });
      area.appendChild(legend);
    }

    if (state.members.length === 0 || state.sessions.length === 0) {
      const p = document.createElement("p");
      p.className = "empty-hint";
      p.textContent = "メンバーとタイムテーブルを設定すると、ここに香盤表が表示されます。";
      area.appendChild(p);
      return;
    }

    [1, 2].forEach((day) => {
      const daySessions = sortedSessions().filter((s) => s.day === day);
      if (daySessions.length === 0) return;
      const block = document.createElement("div");
      block.className = "display-day-block";
      const dateLabel = day === 1 ? state.meta.day1Date : state.meta.day2Date;
      block.innerHTML = `<h3>Day${day}${dateLabel ? `（${dateLabel}）` : ""}</h3>`;

      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      const table = document.createElement("table");
      table.className = "grid";

      const thead = document.createElement("thead");
      const hr = document.createElement("tr");
      hr.innerHTML = '<th class="time-col">時間 / セッション</th><th>準備物</th>';
      state.members.forEach((m) => {
        const th = document.createElement("th");
        th.textContent = m.name || "(無名)";
        hr.appendChild(th);
      });
      const noteTh = document.createElement("th");
      noteTh.textContent = "備考";
      hr.appendChild(noteTh);
      thead.appendChild(hr);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      daySessions.forEach((s) => {
        const tr = document.createElement("tr");
        const timeTd = document.createElement("td");
        timeTd.className = "time-col";
        timeTd.innerHTML = `<div class="s-time">${timeRange(s.start, s.end)}</div><div class="s-name">${escapeHtml(s.title || "(無題)")}</div>`;
        tr.appendChild(timeTd);
        const prepTd = document.createElement("td");
        prepTd.className = "time-col";
        prepCellContent(prepTd, getTimedPrep(s));
        tr.appendChild(prepTd);
        state.members.forEach((m) => {
          const td = document.createElement("td");
          renderCellContent(td, getAssignment(s.id, m.id), s);
          tr.appendChild(td);
        });
        const noteTd = document.createElement("td");
        noteTd.className = "time-col";
        prepCellContent(noteTd, getNotes(s.id));
        tr.appendChild(noteTd);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      block.appendChild(wrap);
      area.appendChild(block);
    });
  }

  // ============================================================
  // エクスポート / インポート
  // ============================================================
  function segmentsToText(segments, session) {
    return segments.map((seg) => {
      const role = getRole(seg.roleId);
      const name = role ? role.name : "(不明)";
      if (coversWholeSession(session, seg)) return name;
      const r = segRange(session, seg);
      return `${name}(${timeRange(r.start, r.end)})`;
    }).join(" / ");
  }

  function exportCsv() {
    const rows = [];
    rows.push(["日", "開始", "終了", "セッション", "準備物", ...state.members.map((m) => m.name || "(無名)"), "備考"]);
    [1, 2].forEach((day) => {
      sortedSessions().filter((s) => s.day === day).forEach((s) => {
        const row = [`Day${day}`, s.start || "", s.end || "", s.title || "", prepToText(getTimedPrep(s))];
        state.members.forEach((m) => row.push(segmentsToText(getAssignment(s.id, m.id), s)));
        row.push(prepToText(getNotes(s.id)));
        rows.push(row);
      });
    });
    const csv = rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
    // Excel での文字化け防止に UTF-8 BOM を付与
    download("﻿" + csv, exportFileName("csv"), "text/csv;charset=utf-8");
  }

  function csvCell(v) {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportJson() {
    download(JSON.stringify(state, null, 2), exportFileName("json"), "application/json");
  }

  function importJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const p = JSON.parse(reader.result);
        if (!p.members || !p.sessions || !p.roles) throw new Error("形式が不正です");
        state = migratePrep(Object.assign(defaultState(), p));
        save();
        renderAll();
        alert("インポートが完了しました。");
      } catch (e) {
        alert("インポートに失敗しました: " + e.message);
      }
    };
    reader.readAsText(file);
  }

  // ============================================================
  // Excel (.xlsx) エクスポート
  //  - 5分刻みの行を生成
  //  - 担当の役割名を記載し、役割の色で背景を塗りつぶす（連続セルは結合）
  //  JSZip を用いて OOXML(.xlsx) を生成する。
  // ============================================================
  const SLOT_MIN = 5;
  const XLSX_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

  function colLetter(n) {
    let s = "";
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function escapeXml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
  }
  function minToLabel(t) { return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; }
  function colorToArgb(hex) {
    const m = String(hex || "").match(/^#?([0-9a-fA-F]{6})$/);
    return "FF" + (m ? m[1].toUpperCase() : "FFFFFF");
  }

  // 連続して同じキーが並ぶ区間（ラン）を求める。null は結合しない（個別）。
  function runs(arr) {
    const res = [];
    let i = 0;
    while (i < arr.length) {
      if (arr[i] == null) { res.push({ start: i, len: 1, key: null }); i++; continue; }
      let j = i;
      while (j + 1 < arr.length && arr[j + 1] === arr[i]) j++;
      res.push({ start: i, len: j - i + 1, key: arr[i] });
      i = j + 1;
    }
    return res;
  }

  // スタイル定義（cellXfs のインデックス）
  // 0:default 1:header 2:time 3:title 4:empty(枠線のみ) 5+:役割ごと
  const XF = { DEFAULT: 0, HEADER: 1, TIME: 2, TITLE: 3, EMPTY: 4, ROLE_BASE: 5 };
  function roleXf(roleIndex) { return XF.ROLE_BASE + roleIndex; }

  function buildStylesXml() {
    const roleFills = state.roles.map((r) =>
      `<fill><patternFill patternType="solid"><fgColor rgb="${colorToArgb(r.color)}"/><bgColor indexed="64"/></patternFill></fill>`
    ).join("");
    const roleXfs = state.roles.map((_, i) =>
      `<xf numFmtId="0" fontId="0" fillId="${3 + i}" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>`
    ).join("");
    const fillCount = 3 + state.roles.length; // none, gray125, header(=2), roles...
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${XLSX_NS}">
<fonts count="2"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="${fillCount}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/><bgColor indexed="64"/></patternFill></fill>${roleFills}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color indexed="64"/></left><right style="thin"><color indexed="64"/></right><top style="thin"><color indexed="64"/></top><bottom style="thin"><color indexed="64"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${5 + state.roles.length}">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
${roleXfs}
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  }

  function cellXml(ref, styleIdx, text) {
    if (text == null || text === "") return `<c r="${ref}" s="${styleIdx}"/>`;
    return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
  }

  function buildSheetXml(day) {
    const daySessions = sortedSessions().filter((s) => s.day === day);
    const startMins = daySessions.map((s) => toMin(s.start)).filter((v) => v !== null);
    const endMins = daySessions.map((s) => toMin(s.end)).filter((v) => v !== null);
    if (startMins.length === 0 || endMins.length === 0) return null;
    const startMin = Math.min(...startMins);
    const endMin = Math.max(...endMins);

    const slots = [];
    for (let t = startMin; t < endMin; t += SLOT_MIN) slots.push(t);
    const members = state.members;
    const roleIndexOf = {};
    state.roles.forEach((r, i) => { roleIndexOf[r.id] = i; });

    const sessionAt = (t) => daySessions.find((s) => {
      const a = toMin(s.start), b = toMin(s.end);
      return a !== null && b !== null && a <= t && t < b;
    });
    const roleAt = (member, t) => {
      const sess = sessionAt(t);
      if (!sess) return null;
      const seg = getAssignment(sess.id, member.id).find((g) => {
        const r = segRange(sess, g); // 時刻未指定 = セッション全体
        const a = toMin(r.start), b = toMin(r.end);
        return a !== null && b !== null && a <= t && t < b;
      });
      return seg ? seg.roleId : null;
    };

    // 列構成: A=開始 B=〜 C=終了 D=タイムスケジュール E=配布タイミング F〜=メンバー 準備物 備考(最右)
    const TIMING_COL = 5;                  // 配布タイミング列（★）
    const MEMBER_COL0 = 6;                 // メンバー列の開始番号
    const PREP_COL = 6 + members.length;   // 準備物列
    const NOTE_COL = 7 + members.length;   // 備考列（一番右）

    // 各列のキー配列（結合判定用）
    const titleKeys = slots.map((t) => { const s = sessionAt(t); return s ? s.id : null; });
    const memberKeys = members.map((m) => slots.map((t) => roleAt(m, t)));

    // 準備物・備考: 各アイテムを「時刻を含む5分スロット」の行に配置（複数は連結）
    const itemsByRow = (getter) => {
      const arr = slots.map(() => []);
      daySessions.forEach((s) => {
        getter(s).forEach((it) => {
          const tm = toMin(it.time);
          if (tm === null || !it.name) return;
          const slot = Math.floor(tm / SLOT_MIN) * SLOT_MIN;
          let idx = Math.round((slot - startMin) / SLOT_MIN);
          if (idx < 0) idx = 0;
          if (idx > slots.length - 1) idx = slots.length - 1;
          arr[idx].push(it.name);
        });
      });
      return arr;
    };
    const prepByRow = itemsByRow(ITEM_KIND.prep.timed);
    const noteByRow = itemsByRow(ITEM_KIND.notes.timed);

    // 行数 = ヘッダ1 + slots
    const rowsXml = [];
    const merges = [];

    // ヘッダ行
    let header = `<row r="1">`;
    header += cellXml("A1", XF.HEADER, "時間");
    header += cellXml("B1", XF.HEADER, "");
    header += cellXml("C1", XF.HEADER, "");
    header += cellXml("D1", XF.HEADER, "タイムスケジュール");
    header += cellXml(`${colLetter(TIMING_COL)}1`, XF.HEADER, "配布タイミング");
    members.forEach((m, i) => { header += cellXml(`${colLetter(MEMBER_COL0 + i)}1`, XF.HEADER, m.name || "(無名)"); });
    header += cellXml(`${colLetter(PREP_COL)}1`, XF.HEADER, "準備物");
    header += cellXml(`${colLetter(NOTE_COL)}1`, XF.HEADER, "備考");
    header += `</row>`;
    rowsXml.push(header);
    merges.push("A1:C1");

    // タイトル列の結合（セッション単位）
    const titleStyleByRow = new Array(slots.length).fill(XF.EMPTY);
    const titleTextByRow = new Array(slots.length).fill("");
    runs(titleKeys).forEach((run) => {
      if (run.key == null) return; // 枠線のみ
      const sess = daySessions.find((s) => s.id === run.key);
      const dur = (toMin(sess.end) - toMin(sess.start));
      const text = `${sess.title || "(無題)"}（${dur}分）`;
      titleStyleByRow[run.start] = XF.TITLE;
      titleTextByRow[run.start] = text;
      for (let k = 1; k < run.len; k++) titleStyleByRow[run.start + k] = XF.TITLE;
      if (run.len > 1) {
        const top = run.start + 2, bottom = run.start + run.len - 1 + 2;
        merges.push(`D${top}:D${bottom}`);
      }
    });

    // メンバー列の結合（役割の連続単位）
    const memStyleByRow = members.map(() => new Array(slots.length).fill(XF.EMPTY));
    const memTextByRow = members.map(() => new Array(slots.length).fill(""));
    members.forEach((m, mi) => {
      runs(memberKeys[mi]).forEach((run) => {
        if (run.key == null) return;
        const xf = roleXf(roleIndexOf[run.key]);
        const role = getRole(run.key);
        memStyleByRow[mi][run.start] = xf;
        memTextByRow[mi][run.start] = role ? (role.name || "(無名)") : "";
        for (let k = 1; k < run.len; k++) memStyleByRow[mi][run.start + k] = xf;
        if (run.len > 1) {
          const col = colLetter(MEMBER_COL0 + mi);
          const top = run.start + 2, bottom = run.start + run.len - 1 + 2;
          merges.push(`${col}${top}:${col}${bottom}`);
        }
      });
    });

    // データ行
    slots.forEach((t, r) => {
      const rowNum = r + 2;
      let row = `<row r="${rowNum}">`;
      row += cellXml(`A${rowNum}`, XF.TIME, minToLabel(t));
      row += cellXml(`B${rowNum}`, XF.TIME, "〜");
      row += cellXml(`C${rowNum}`, XF.TIME, minToLabel(t + SLOT_MIN));
      row += cellXml(`D${rowNum}`, titleStyleByRow[r], titleTextByRow[r]);
      const prepText = prepByRow[r].join(" / ");
      // 配布タイミング列: 準備物のある行に★
      row += cellXml(`${colLetter(TIMING_COL)}${rowNum}`, XF.TIME, prepText ? "★" : "");
      members.forEach((m, mi) => {
        row += cellXml(`${colLetter(MEMBER_COL0 + mi)}${rowNum}`, memStyleByRow[mi][r], memTextByRow[mi][r]);
      });
      // 準備物列: 準備物名
      row += cellXml(`${colLetter(PREP_COL)}${rowNum}`, prepText ? XF.TITLE : XF.EMPTY, prepText);
      // 備考列（一番右）: 備考内容
      const noteText = noteByRow[r].join(" / ");
      row += cellXml(`${colLetter(NOTE_COL)}${rowNum}`, noteText ? XF.TITLE : XF.EMPTY, noteText);
      row += `</row>`;
      rowsXml.push(row);
    });

    const lastCol = colLetter(NOTE_COL);
    const cols = `<cols>` +
      `<col min="1" max="1" width="7" customWidth="1"/>` +
      `<col min="2" max="2" width="3" customWidth="1"/>` +
      `<col min="3" max="3" width="7" customWidth="1"/>` +
      `<col min="4" max="4" width="24" customWidth="1"/>` +
      `<col min="${TIMING_COL}" max="${TIMING_COL}" width="12" customWidth="1"/>` +
      `<col min="${MEMBER_COL0}" max="${MEMBER_COL0 + members.length - 1}" width="9" customWidth="1"/>` +
      `<col min="${PREP_COL}" max="${PREP_COL}" width="20" customWidth="1"/>` +
      `<col min="${NOTE_COL}" max="${NOTE_COL}" width="20" customWidth="1"/>` +
      `</cols>`;
    const mergeXml = merges.length
      ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>`
      : "";

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${XLSX_NS}"><dimension ref="A1:${lastCol}${slots.length + 1}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rowsXml.join("")}</sheetData>${mergeXml}</worksheet>`;
  }

  async function exportXlsx() {
    if (typeof JSZip === "undefined") {
      alert("Excel生成ライブラリ(JSZip)の読み込みに失敗しました。ページを再読み込みしてください。");
      return;
    }
    const days = [1, 2].filter((d) => state.sessions.some((s) => s.day === d));
    if (state.members.length === 0 || days.length === 0) {
      alert("メンバーとタイムテーブルを設定してください。");
      return;
    }
    const sheets = days.map((d) => ({ day: d, xml: buildSheetXml(d) })).filter((s) => s.xml);
    if (sheets.length === 0) { alert("出力できるセッションがありません。"); return; }

    const n = sheets.length;
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

    const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${XLSX_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="Day${s.day}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`;

    const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

    const zip = new JSZip();
    zip.file("[Content_Types].xml", contentTypes);
    zip.file("_rels/.rels", rootRels);
    zip.file("xl/workbook.xml", workbook);
    zip.file("xl/_rels/workbook.xml.rels", workbookRels);
    zip.file("xl/styles.xml", buildStylesXml());
    sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, s.xml));

    const blob = await zip.generateAsync({
      type: "blob",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportFileName("xlsx");
    a.click();
    URL.revokeObjectURL(url);
  }

  // ---------- 別サービスのイベントJSON取り込み ----------
  // 想定フォーマット例: { eventName, startDate, endDate,
  //   committeeMembers: ["氏名", ...],
  //   day1Sessions: [{ startTime, endTime, title, ... }], day2Sessions: [...] }
  function importEventData(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const p = JSON.parse(reader.result);
        // 委員長(committeeChair)を先頭に、続けて委員(committeeMembers)を取り込む。
        // 既に committeeMembers に委員長が含まれている場合は重複させない。
        const memberNames = Array.isArray(p.committeeMembers) ? p.committeeMembers : [];
        const chair = p.committeeChair ? String(p.committeeChair).trim() : "";
        const members = [];
        if (chair) members.push(chair);
        memberNames.forEach((name) => {
          const n = String(name).trim();
          if (n && n !== chair) members.push(n);
        });
        const d1 = Array.isArray(p.day1Sessions) ? p.day1Sessions : [];
        const d2 = Array.isArray(p.day2Sessions) ? p.day2Sessions : [];
        if (members.length === 0 && d1.length === 0 && d2.length === 0) {
          throw new Error("committeeChair / committeeMembers / day1Sessions / day2Sessions が見つかりません");
        }
        const ok = confirm(
          `イベントデータを取り込みます。\n` +
          `・メンバー: ${members.length}名\n` +
          `・セッション: ${d1.length + d2.length}件（Day1 ${d1.length} / Day2 ${d2.length}）\n\n` +
          `既存の「メンバー」「タイムテーブル」「担当設定」は置き換えられます。\n` +
          `（「役割」の設定はそのまま残ります）\n\nよろしいですか？`
        );
        if (!ok) return;

        // メンバー
        state.members = members
          .map((name) => String(name).trim())
          .filter((name) => name)
          .map((name) => ({ id: uid("m"), name }));

        // セッション（休憩・昼食などのブロックも含めて全て取り込む）
        const toSession = (s, day) => ({
          id: uid("s"),
          day,
          title: String(s.title || "").trim(),
          start: normalizeTime(s.startTime),
          end: normalizeTime(s.endTime),
        });
        state.sessions = [
          ...d1.map((s) => toSession(s, 1)),
          ...d2.map((s) => toSession(s, 2)),
        ];

        // セッション/メンバーのIDが変わるため、担当・準備物・備考データはクリア
        state.assignments = {};
        state.prep = {};
        state.notes = {};

        // 任意項目: イベント名・各日の日付
        if (p.eventName) state.meta.title = String(p.eventName).trim();
        const sd = parseJpDate(p.startDate); if (sd) state.meta.day1Date = sd;
        const ed = parseJpDate(p.endDate); if (ed) state.meta.day2Date = ed;

        save();
        renderAll();
        alert(`取り込みが完了しました。\nメンバー ${state.members.length}名 / セッション ${state.sessions.length}件`);
      } catch (e) {
        alert("取り込みに失敗しました: " + e.message);
      }
    };
    reader.readAsText(file);
  }

  // "9:00" / "09:00" → "09:00"（time入力用に2桁ゼロ埋め）
  function normalizeTime(t) {
    const m = String(t || "").match(/(\d{1,2}):(\d{2})/);
    if (!m) return "";
    return String(m[1]).padStart(2, "0") + ":" + m[2];
  }

  // "2026年6月27日（土）" → "2026-06-27"
  function parseJpDate(s) {
    const m = String(s || "").match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
    if (!m) return "";
    return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  }

  function exportFileName(ext) {
    const base = (state.meta.title || "kouban").replace(/[\\/:*?"<>|]/g, "_");
    return `${base}_香盤表.${ext}`;
  }

  function download(content, filename, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ============================================================
  // ユーティリティ
  // ============================================================
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function renderAll() {
    renderMembers();
    renderRoles();
    renderSessions();
    renderAssign();
    renderPrep();
    renderDisplay();
  }

  // ============================================================
  // 初期化 / イベント
  // ============================================================
  // 担当設定の表を画面の残りの高さに収め、表の中だけでスクロールさせる。
  // （ページ側がスクロールすると、表のヘッダー行が画面上部の固定ヘッダーに隠れるため）
  function fitAssignTableHeight() {
    const wrap = el("assignTableWrap");
    if (!wrap || el("panel-assign").hidden) return;
    const top = wrap.getBoundingClientRect().top + window.scrollY;
    wrap.style.maxHeight = `max(320px, calc(100vh - ${Math.round(top)}px - 24px))`;
  }

  function init() {
    window.addEventListener("resize", fitAssignTableHeight);
    initTabs();

    // メンバー
    el("addMember").addEventListener("click", () => {
      state.members.push({ id: uid("m"), name: "" });
      save();
      renderMembers();
    });

    // 役割
    el("addRole").addEventListener("click", () => {
      const color = PALETTE[state.roles.length % PALETTE.length];
      state.roles.push({ id: uid("r"), name: "", color });
      save();
      renderRoles();
    });

    // タイムテーブル
    el("confTitle").addEventListener("input", (e) => { state.meta.title = e.target.value; save(); });
    el("day1Date").addEventListener("change", (e) => { state.meta.day1Date = e.target.value; save(); renderSessions(); });
    el("day2Date").addEventListener("change", (e) => { state.meta.day2Date = e.target.value; save(); renderSessions(); });

    // イベントJSON取り込み
    el("importEvent").addEventListener("click", () => el("importEventFile").click());
    el("importEventFile").addEventListener("change", (e) => {
      if (e.target.files[0]) importEventData(e.target.files[0]);
      e.target.value = "";
    });

    // 担当モーダル
    el("addSegment").addEventListener("click", addSegment);
    el("unsplitSegments").addEventListener("click", unsplitSegments);
    el("assignSave").addEventListener("click", saveAssign);
    el("assignCancel").addEventListener("click", closeAssignModal);
    el("assignClear").addEventListener("click", () => {
      if (!modalCtx) return;
      modalCtx.split = false;
      modalCtx.segs = [emptySeg()];
      renderSegments();
    });
    el("assignModal").addEventListener("click", (e) => {
      if (e.target === el("assignModal")) closeAssignModal();
    });

    // 準備物・備考モーダル（共通）
    el("addPrep").addEventListener("click", () => {
      if (!itemCtx) return;
      const items = currentItems();
      items.push(emptyItem());
      renderItemRows(items);
    });
    el("prepSave").addEventListener("click", saveItem);
    el("prepCancel").addEventListener("click", closeItemModal);
    el("prepClear").addEventListener("click", () => {
      if (!itemCtx) return;
      renderItemRows([emptyItem()]);
    });
    el("prepModal").addEventListener("click", (e) => {
      if (e.target === el("prepModal")) closeItemModal();
    });

    // 表示タブ：エクスポート/インポート
    el("exportXlsx").addEventListener("click", () => {
      exportXlsx().catch((e) => alert("Excel出力に失敗しました: " + e.message));
    });
    el("exportCsv").addEventListener("click", exportCsv);
    el("exportJson").addEventListener("click", exportJson);
    el("importJson").addEventListener("click", () => el("importFile").click());
    el("importFile").addEventListener("change", (e) => {
      if (e.target.files[0]) importJson(e.target.files[0]);
      e.target.value = "";
    });
    el("printBtn").addEventListener("click", () => window.print());

    renderAll();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
