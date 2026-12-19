// ==UserScript==
// @name         Waze Parallel Segments Beta
// @version      2026.12.19.03
// @description  Splits two-way segments into parallel one-way carriageways, and adjusts existing one-way segments to be parallel to a user-drawn guide line. Supports both left-hand and right-hand traffic countries.
// @author       kid4rm90s & copilot (original author J0N4S13)
// @include 	 /^https:\/\/(www|beta)\.waze\.com\/(?!user\/)(.{2,6}\/)?editor.*$/
// @exclude      https://www.waze.com/user/*editor/*
// @exclude      https://www.waze.com/*/user/*editor/*
// @connect      greasyfork.org
// @connect      raw.githubusercontent.com
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @require 	 https://greasyfork.org/scripts/560385/code/WazeToastr.js
// @require      https://update.greasyfork.org/scripts/597539/WME%20Key%20Codes.js
// @require      https://cdn.jsdelivr.net/npm/@turf/turf@7/turf.min.js
// @namespace    https://greasyfork.org/users/1087400
/* 
Original Author Thanks : J0N4S13 (jonathanserrario@gmail.com)
Migrated to WME SDK by kid4rm90s
*/
// @downloadURL https://raw.githubusercontent.com/kid4rm90s/Waze-Parallel-Segments/Beta/Waze-Parallel-Segments-Beta.user.js
// @updateURL https://raw.githubusercontent.com/kid4rm90s/Waze-Parallel-Segments/Beta/Waze-Parallel-Segments-Beta.user.js

// ==/UserScript== 
/* global WazeToastr, turf, WMEKeyCodes */
/**To Do */
// Select segment at one side and another same segment at the other side and it will select all the segments in between.
(function () {
    'use strict';

    // ─── Script metadata ────────────────────────────────────────────────────────
    const updateMessage = `<strong>What's new?</strong><br>` +
        `• Fixed multi-segment split save error<br><br>` +
        `<em>Enjoy Mapping!</em>`;
    const scriptName = GM_info.script.name;
    const scriptVersion = GM_info.script.version;
    const downloadUrl = 'https://raw.githubusercontent.com/kid4rm90s/Waze-Parallel-Segments/Beta/Waze-Parallel-Segments-Beta.user.js';
    const forumURL = 'https://github.com/kid4rm90s/Waze-Parallel-Segments/issues';
    const scriptPageUrl = 'https://greasyfork.org/en/scripts/491466-waze-parallel-segments';

    // ─── Road type filtering ────────────────────────────────────────────────────
    // Non-road / pedestrian / ferry types excluded from split and make-parallel:
    // 5 = Walking Trail, 9 = Walkway, 10 = Pedestrian Boardwalk, 15 = Ferry,
    // 16 = Stairway, 18 = Railroad, 19 = Runway/Taxiway. Combined with SDK seg.isDrivable.
    const excludedRoadIds = [5, 9, 10, 15, 16, 18, 19];
    const isEligibleSegment = (seg) =>
        Boolean(seg) && seg.isDrivable !== false && !excludedRoadIds.includes(seg.roadType);

    // Minimum clearance (metres) the drawn guide line must leave past the
    // furthest projection of the selected segments, at both ends.
    const GUIDE_CLEARANCE_M = 5;
    // Miter cap for the guide-line offset. Offsetting a vertex by halfD / cos(theta/2)
    // would push a sharp corner arbitrarily far out, so the factor is clamped here.
    // 2.0 covers deflections up to 120 degrees; past that the vertex under-offsets
    // slightly rather than spiking.
    const OFFSET_MITER_MAX = 2.0;
    // Rounded joins on the convex side of a bend: number of arc steps. Even, so the arc
    // has a well-defined middle point. The offset stays exact whatever this is, because
    // the arc radius is exactly halfD.
    const OFFSET_ARC_STEPS = 2;
    // A position within this fraction of an edge end counts as landing on the vertex
    // itself, so both neighbouring segments agree on where the shared node goes.
    const VERTEX_EPS = 1e-6;
    // The same tolerance in metres, for deciding whether a guide vertex lies strictly
    // inside a segment's span.
    const VERTEX_EPS_M = 0.01;
    // Sanity bounds for the "distance between segments" input. The dropdown only
    // offers 5–45 m; the upper bound exists purely to catch a bad value (e.g. a
    // typed 1000) before it flings segments off the road.
    const MAX_PARALLEL_GAP_M = 200;
    // A reconciled segment shorter than this is treated as collapsed — WME
    // rejects zero-length geometry, so the run is aborted before any mutation.
    const MIN_SEGMENT_SPAN_M = 0.1;
    // How far the point handed to AddNode may sit from a participating segment's end
    // before the placement is reported as wrong. WME accepts a point that misses and
    // silently drags the segment to meet the new node, so this is measured, not assumed.
    const ADD_NODE_TOLERANCE_M = 0.05;

    // ─── Shared distance, UI state & shortcut persistence ───────────────────────
    const DISTANCE_STORAGE_KEY = 'metersSplitSegment';
    const DEFAULT_DISTANCE_M = 5;
    const DISTANCE_OPTIONS = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 19, 21, 23, 25, 27, 30, 32, 35, 37, 40, 42, 45];
    const UI_STATE_STORAGE_KEY = 'wme_parallel_segments_ui_v1';
    const SHORTCUT_STORAGE_KEY = 'wme_parallel_segments_shortcut_v1';
    const SMART_SHORTCUT_ID = 'wme-parallel-segments-smart-action';

    const language = {
        btnSplit: "Split the segments",
        btnMakeParallel: "Make it parallel",
        strMeters: "m",
        strDistance: "Distance between the two parallel segments:",
        strSelMoreSeg: "Since you have more than 1 segment selected, to use this function make sure that you have selected segments sequentially (from one end to the other) and after executing the script, VERIFY the result obtained.",
        strMakeParallelConfirm: "You are about to make {count} segments parallel. Continue?",
        strMakeParallelGuide: "Draw a guide line on the map — the selected segments will become parallel to it.",
        strMakeParallelSuccess: "Successfully made {count} segment{plural} parallel with {distance}m gap!",
        strMakeParallelBadDistance: "Choose a valid distance (a positive number of metres) before making segments parallel.",
        strGuideTooShort: "Guide line is too short. The drawn line must extend past both ends of the selected segments (minimum {margin}m clearance at each end).",
        strMakeParallelFailed: "Could not make the segments parallel — the changes were rolled back. See the console for details.",
        strSplitFailed: "Could not split the segments — the changes were rolled back. See the console for details.",
        strDrawingInProgress: "A drawing is already in progress — finish or cancel it first.",
        strEditingNotAllowed: "Editing is currently disabled in WME — unlock/zoom in or exit read-only mode first.",
        strWouldCollapse: "That distance collapses at least one selected segment to a point — nothing was changed. Try a smaller gap.",
        strShortcutDesc: "Split two-way segment(s) or Make one-way segments parallel",
        strShortcutNoSelection: "Select 1+ two-way segment(s) to split, or 2+ one-way segments to make parallel.",
        strShortcutIneligible: "Selection is not eligible: Split needs drivable two-way segment(s) with equal lanes; Make Parallel needs 2+ drivable one-way segments.",
        strShortcutConflict: "Shortcut \"{keys}\" is already in use by WME or another script.",
        strShortcutUnassigned: "Click to set",
        strShortcutBadgeNone: "None",
        strShortcutRecording: "Press keys… (Esc)"
    };

    // ─── State tracking across multi-segment splits ──────────────────────────
    let last_node_A = null;
    let last_node_B = null;
    let last_coord_left_first = null;
    let last_coord_left_last = null;
    let last_coord_right_first = null;
    let last_coord_right_last = null;

    // ─── SDK instance & async concurrency guards ─────────────────────────────
    let sdk = null;
    let isRunning = false;
    let selectionSeq = 0;

    function setActionButtonsDisabled(disabled) {
        for (const id of ['btnSplitSegments', 'btnMakeParallel']) {
            const btn = document.getElementById(id);
            if (!btn) continue;
            if (disabled) btn.setAttribute('disabled', 'true');
            else btn.removeAttribute('disabled');
        }
    }

    // ─── Rollback helper (async WME SDK) ─────────────────────────────────────
    // Undoes our own mutations back to a previously recorded unsaved-change count.
    async function rollbackToUnsavedCount(unsavedBefore) {
        // Re-read the live count every pass: WME may coalesce several of our
        // mutations into one undo entry, so a pre-computed step count would
        // over-revert and delete edits the user made before this run. Stop as
        // soon as the count stops falling, and cap the loop defensively.
        for (let guard = 0; guard < 500 && (await sdk.Editing.getUnsavedChangesCount()) > unsavedBefore; guard++) {
            const before = await sdk.Editing.getUnsavedChangesCount();
            try {
                await sdk.Editing.undo();
            } catch (undoEx) {
                console.error(`${scriptName} rollback undo failed:`, undoEx);
                break;
            }
            if ((await sdk.Editing.getUnsavedChangesCount()) >= before) break; // no progress
        }
    }

    // ─── Debug tracing ───────────────────────────────────────────────────────
    // Set to true to show all console.log output in DevTools; when false, all
    // console.log messages are silenced (warnings and errors still appear).
    const DEBUG = false;
    const log = (...args) => { if (DEBUG) console.log(...args); };

    // ─── Traffic side ────────────────────────────────────────────────────────
    // Re-detected on every split so switching between LHT/RHT countries in the
    // same session always uses the correct setting. Defaults to true (LHT) as a
    // safe fallback if the country cannot be resolved yet.
    let isLeftHandTraffic = true;

    // Detects LHT/RHT for the current edit context.
    // Primary:  Segments.getAddress({ segmentId }) → address.country.isLeftHandTraffic.
    //           Tied to the segment's own data — reliable in cross-border areas.
    // Fallback: Countries.getTopCountry() — viewport-based, used at init before
    //           any segment is available, or if the segment address has no country.
    async function detectTrafficSide(segmentId) {
        if (segmentId != null) {
            try {
                const address = await sdk.DataModel.Segments.getAddress({ segmentId });
                if (address?.country != null) {
                    isLeftHandTraffic = address.country.isLeftHandTraffic ?? true;
                    log(`${scriptName} Traffic side:`, isLeftHandTraffic ? 'LHT' : 'RHT', '— country (from segment address):', address.country.name);
                    return;
                }
            } catch (e) {
                log(`${scriptName} Segment-address country detection failed:`, e);
            }
        }
        // Fallback: top country for the current map view.
        try {
            const topCountry = await sdk.DataModel.Countries.getTopCountry();
            if (topCountry != null) {
                isLeftHandTraffic = topCountry.isLeftHandTraffic ?? true;
                log(`${scriptName} Traffic side:`, isLeftHandTraffic ? 'LHT' : 'RHT', '— country (from getTopCountry):', topCountry.name);
                return;
            }
        } catch (e) {
            log(`${scriptName} getTopCountry() failed:`, e);
        }
        log(`${scriptName} Could not detect traffic side — keeping`, isLeftHandTraffic ? 'LHT' : 'RHT');
    }

    // ─── Bootstrap ───────────────────────────────────────────────────────────
    function bootstrap() {
        const win = unsafeWindow || window;
        if (win.SDK_INITIALIZED) {
            win.SDK_INITIALIZED.then(initSdk).catch((err) => {
                console.error(`${scriptName} SDK initialization failed:`, err);
            });
        } else {
            console.warn(`${scriptName} SDK_INITIALIZED is undefined`);
        }
    }

    async function initSdk() {
        const win = unsafeWindow || window;
        sdk = win.getWmeSdk({
            scriptId: 'Waze-Parallel-Segments',
            scriptName: scriptName,
            mode: 'async'
        });
        if (await sdk.State.isReady()) {
            await init();
        } else {
            sdk.Events.once({ eventName: 'wme-ready' }).then(init);
        }
    }

    async function init() {
        // Best-effort early detection — no segment yet, falls back to getTopCountry().
        await detectTrafficSide(null);
        // Register smart shortcut & Scripts sidebar tab
        await initShortcut();
        await initSidebarTab();
        // Register for selection & sidebar/settings events (Events.on stays synchronous in async mode)
        sdk.Events.on({ eventName: 'wme-selection-changed', eventHandler: onSelectionChanged });
        sdk.Events.on({
            eventName: 'wme-sidebar-tab-opened',
            eventHandler: () => {
                syncDistanceUi();
                syncShortcutFromSdk();
            }
        });
        sdk.Events.on({
            eventName: 'wme-user-settings-changed',
            eventHandler: () => { syncShortcutFromSdk(); }
        });
        // Run once on startup in case something is already selected
        onSelectionChanged();
    }

    // ─── Shared distance state & two-way UI sync ─────────────────────────────
    let isSyncingDistance = false;

    function getSelectedDistance() {
        const saved = localStorage.getItem(DISTANCE_STORAGE_KEY);
        if (saved !== null) {
            const parsedSaved = parseFloat(saved);
            if (Number.isFinite(parsedSaved) && parsedSaved > 0 && parsedSaved <= MAX_PARALLEL_GAP_M) {
                return parsedSaved;
            }
        }
        const segSelect = document.getElementById('segmentsDistance');
        if (segSelect && segSelect.value) {
            const parsedDom = parseFloat(segSelect.value);
            if (Number.isFinite(parsedDom) && parsedDom > 0 && parsedDom <= MAX_PARALLEL_GAP_M) {
                return parsedDom;
            }
        }
        return DEFAULT_DISTANCE_M;
    }

    function syncDistanceUi(targetVal) {
        if (isSyncingDistance) return;
        isSyncingDistance = true;
        try {
            const dist = targetVal ?? getSelectedDistance();
            const distStr = String(dist);

            const segSelect = document.getElementById('segmentsDistance');
            if (segSelect) {
                if (segSelect.getAttribute('value') !== distStr) segSelect.setAttribute('value', distStr);
                if (segSelect.value !== distStr) segSelect.value = distStr;
            }

            const sidebarSelect = document.getElementById('wme-ps-distance-select');
            if (sidebarSelect && sidebarSelect.value !== distStr) {
                sidebarSelect.value = distStr;
            }

            const sidebarBadge = document.getElementById('wme-ps-distance-badge');
            if (sidebarBadge) {
                sidebarBadge.textContent = `${dist} ${language.strMeters}`;
            }
        } finally {
            isSyncingDistance = false;
        }
    }

    function setSelectedDistance(rawVal) {
        const parsed = parseFloat(rawVal);
        if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_PARALLEL_GAP_M) return;
        localStorage.setItem(DISTANCE_STORAGE_KEY, String(parsed));
        syncDistanceUi(parsed);
    }

    // ─── Shared segment eligibility evaluation ───────────────────────────────
    function evaluateSegmentSelection(segments) {
        if (!Array.isArray(segments) || segments.length === 0) {
            return { canSplit: false, canMakeParallel: false };
        }
        let hasValid = false;
        let canSplit = true;
        let canMakeParallel = segments.length >= 2;

        for (const seg of segments) {
            if (!seg) {
                canSplit = false;
                canMakeParallel = false;
                continue;
            }
            hasValid = true;
            if (!isEligibleSegment(seg)) {
                canSplit = false;
                canMakeParallel = false;
                continue;
            }
            const fwdLanes = seg.fromLanesInfo?.numberOfLanes ?? 0;
            const revLanes = seg.toLanesInfo?.numberOfLanes ?? 0;
            if (fwdLanes !== revLanes || !seg.isTwoWay) {
                canSplit = false;
            }
            if (seg.isTwoWay) {
                canMakeParallel = false;
            }
        }

        if (!hasValid) return { canSplit: false, canMakeParallel: false };
        return { canSplit, canMakeParallel };
    }

    // ─── Smart keyboard shortcut (via WMEKeyCodes + WME SDK Shortcuts) ───────
    let isRecordingShortcut = false;
    let activeRecordCleanup = null;
    let sidebarTabPane = null;
    let shortcutSyncTimer = null;
    let conflictBlockedShortcut = false;

    function getKC() {
        const win = unsafeWindow || window;
        return win.WMEKeyCodes || (typeof WMEKeyCodes !== 'undefined' ? WMEKeyCodes : null);
    }

    const MODIFIER_ONLY_KEYCODES = new Set([16, 17, 18, 91, 92, 93]);

    function formatShortcutDisplay(value) {
        const KC = getKC();
        if (!KC) return null;
        const record = KC.normalize(value);
        if (!record.raw) return null;

        const parsed = KC.parseRaw(record.raw);
        if (!parsed) return record.combo;

        const pieces = [];
        if (parsed.mod & KC.MODIFIER.CTRL) pieces.push('Ctrl');
        if (parsed.mod & KC.MODIFIER.ALT) pieces.push('Alt');
        if (parsed.mod & KC.MODIFIER.SHIFT) pieces.push('Shift');
        if (parsed.mod & KC.MODIFIER.META) pieces.push('Meta');
        pieces.push(KC.nameFromKeyCode(parsed.key));
        return pieces.join(' + ');
    }

    function loadSavedShortcutRecord() {
        const KC = getKC();
        if (!KC) return { raw: null, combo: null, keys: null };
        try {
            const stored = localStorage.getItem(SHORTCUT_STORAGE_KEY);
            if (!stored) return KC.normalize(null);
            try {
                return KC.normalize(JSON.parse(stored));
            } catch (parseErr) {
                // Backward-compatible with plain string values ("A+P", "4,80", etc.)
                return KC.normalize(stored);
            }
        } catch (e) {
            return KC.normalize(null);
        }
    }

    function saveShortcutRecord(value) {
        const KC = getKC();
        if (!KC) return; // Never clobber saved records if WMEKeyCodes failed to load
        try {
            const record = KC.normalize(value);
            if (record.raw) {
                localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(record));
            } else {
                localStorage.removeItem(SHORTCUT_STORAGE_KEY);
            }
        } catch (e) {
            console.warn(`${scriptName} could not persist shortcut:`, e);
        }
    }

    async function getRegisteredShortcutKeys() {
        try {
            const all = await sdk.Shortcuts.getAllShortcuts();
            if (!Array.isArray(all)) return null;
            const found = all.find((s) => s.shortcutId === SMART_SHORTCUT_ID);
            return found?.shortcutKeys || null;
        } catch (e) {
            return null;
        }
    }

    function updateShortcutUi(value) {
        if (isRecordingShortcut) return;
        const display = formatShortcutDisplay(value);
        const recordBtn = document.getElementById('wme-ps-shortcut-record');
        const clearBtn = document.getElementById('wme-ps-shortcut-clear');
        const cardBadge = document.getElementById('wme-ps-shortcut-badge');

        if (recordBtn) {
            recordBtn.classList.remove('is-recording');
            recordBtn.classList.toggle('is-unassigned', !display);
            recordBtn.textContent = display || language.strShortcutUnassigned;
            recordBtn.title = display
                ? `Current shortcut: ${display} — click to record a new key combo`
                : 'Click to record a keyboard shortcut';
        }
        if (clearBtn) {
            clearBtn.disabled = !display;
        }
        if (cardBadge) {
            cardBadge.textContent = display || language.strShortcutBadgeNone;
        }
    }

    async function syncShortcutFromSdk() {
        const KC = getKC();
        if (!KC || !sdk?.Shortcuts || isRecordingShortcut) return;

        const heldKeys = await getRegisteredShortcutKeys();
        const heldRecord = KC.normalize(heldKeys);

        // If startup registration hit a key conflict, we registered keyless to preserve the
        // saved record in localStorage — do not clobber it until the user assigns a new key.
        if (conflictBlockedShortcut && !heldRecord.raw) {
            updateShortcutUi(null);
            return;
        }
        if (heldRecord.raw) {
            conflictBlockedShortcut = false;
        }

        const savedRecord = loadSavedShortcutRecord();
        if (heldRecord.raw && savedRecord.raw && KC.equals(heldRecord, savedRecord)) {
            updateShortcutUi(savedRecord);
            return;
        }

        saveShortcutRecord(heldRecord);
        updateShortcutUi(heldRecord);
    }

    async function registerRawShortcut(shortcutKeys) {
        if (await sdk.Shortcuts.isShortcutRegistered({ shortcutId: SMART_SHORTCUT_ID })) {
            try {
                await sdk.Shortcuts.deleteShortcut({ shortcutId: SMART_SHORTCUT_ID });
            } catch (e) { /* ignore if not present */ }
        }
        if (shortcutKeys !== null) {
            try {
                if (await sdk.Shortcuts.areShortcutKeysInUse({ shortcutKeys })) {
                    return 'conflict';
                }
            } catch (e) { /* fall through to createShortcut */ }
        }
        try {
            await sdk.Shortcuts.createShortcut({
                shortcutId: SMART_SHORTCUT_ID,
                description: language.strShortcutDesc,
                shortcutKeys,
                callback: onSmartShortcutTriggered
            });
            return 'ok';
        } catch (err) {
            if (err instanceof sdk.Errors.InvalidStateError || String(err).toLowerCase().includes('already in use')) {
                return 'conflict';
            }
            console.error(`${scriptName} failed to register shortcut:`, err);
            return 'error';
        }
    }

    async function keyWasBound(spelling) {
        const KC = getKC();
        const held = await getRegisteredShortcutKeys();
        if (!held) return false;
        return KC ? KC.equals(held, spelling) : true;
    }

    async function applyShortcutBinding(value, options = {}) {
        const {
            saveOnSuccess = true,
            notifyOnConflict = true,
            preserveSavedOnConflict = false,
            fallbackRecord = null
        } = options;

        const KC = getKC();
        if (!KC) {
            console.warn(`${scriptName} WMEKeyCodes is unavailable — skipping shortcut registration`);
            return { ok: false, reason: 'missing-kc' };
        }

        const record = KC.normalize(value);
        if (!record.raw) {
            conflictBlockedShortcut = false;
            await registerRawShortcut(null);
            if (saveOnSuccess) saveShortcutRecord(null);
            updateShortcutUi(null);
            return { ok: true, record };
        }

        // Leave an already-working resolvable registration untouched
        if (await sdk.Shortcuts.isShortcutRegistered({ shortcutId: SMART_SHORTCUT_ID })) {
            const held = await getRegisteredShortcutKeys();
            if (held && KC.isResolvableCombo(held) && KC.equals(held, record)) {
                conflictBlockedShortcut = false;
                if (saveOnSuccess) saveShortcutRecord(record);
                updateShortcutUi(record);
                return { ok: true, record };
            }
        }

        // Try spellings from WMEKeyCodes.comboCandidates() in order (numeric combo first when
        // readable form carries a glyph/name like "C+↑", so createShortcut() binds a real key).
        const candidates = KC.comboCandidates(record);
        let sawConflict = false;
        let boundSpelling = null;

        for (const spelling of candidates) {
            const outcome = await registerRawShortcut(spelling);
            if (outcome === 'conflict') {
                sawConflict = true;
                break;
            }
            if (outcome === 'ok' && (await keyWasBound(spelling))) {
                boundSpelling = spelling;
                break;
            }
        }

        if (boundSpelling !== null) {
            conflictBlockedShortcut = false;
            if (saveOnSuccess) saveShortcutRecord(record);
            updateShortcutUi(record);
            return { ok: true, record };
        }

        // Conflict or unbindable: preserve saved record on startup, or restore fallback on interactive edit
        if (preserveSavedOnConflict && sawConflict) {
            conflictBlockedShortcut = true;
            await registerRawShortcut(null);
            updateShortcutUi(null);
        } else {
            const fb = KC.normalize(fallbackRecord);
            let restored = false;
            if (fb.raw && !KC.equals(fb, record)) {
                for (const fbSpelling of KC.comboCandidates(fb)) {
                    if ((await registerRawShortcut(fbSpelling)) === 'ok' && (await keyWasBound(fbSpelling))) {
                        restored = true;
                        break;
                    }
                }
            }
            if (!restored) await registerRawShortcut(null);
            updateShortcutUi(restored ? fb : null);
        }

        if (sawConflict && notifyOnConflict) {
            const readable = formatShortcutDisplay(record) || record.combo || record.raw;
            WazeToastr.Alerts.warning(
                scriptName,
                language.strShortcutConflict.replace('{keys}', readable),
                false,
                false,
                4000
            );
        }
        return { ok: false, reason: sawConflict ? 'conflict' : 'error' };
    }

    async function initShortcut() {
        if (!getKC()) {
            console.warn(`${scriptName} WMEKeyCodes not loaded — shortcut registration skipped.`);
            return;
        }
        const savedRecord = loadSavedShortcutRecord();
        await applyShortcutBinding(savedRecord, {
            saveOnSuccess: false,
            notifyOnConflict: true,
            preserveSavedOnConflict: true,
            fallbackRecord: null
        });
    }

    async function onSmartShortcutTriggered() {
        if (isRunning) return;
        const selection = await sdk.Editing.getSelection();
        if (!selection || selection.objectType !== 'segment' || selection.ids.length === 0) {
            WazeToastr.Alerts.info(scriptName, language.strShortcutNoSelection, false, false, 3000);
            return;
        }

        const segments = await Promise.all(
            selection.ids.map((segId) => sdk.DataModel.Segments.getById({ segmentId: segId }))
        );
        const { canSplit, canMakeParallel } = evaluateSegmentSelection(segments);

        if (canSplit) {
            await mainSplitSegments();
        } else if (canMakeParallel) {
            await onMakeParallelClick();
        } else {
            WazeToastr.Alerts.warning(scriptName, language.strShortcutIneligible, false, false, 3500);
        }
    }

    function stopShortcutRecording() {
        if (activeRecordCleanup) {
            activeRecordCleanup();
            activeRecordCleanup = null;
        }
        isRecordingShortcut = false;
    }

    async function startShortcutRecording(recordBtn) {
        const KC = getKC();
        if (!KC) return;

        if (isRecordingShortcut) {
            stopShortcutRecording();
            await syncShortcutFromSdk();
            return;
        }

        const previousRecord = KC.normalize(await getRegisteredShortcutKeys());
        isRecordingShortcut = true;
        recordBtn.classList.add('is-recording');
        recordBtn.classList.remove('is-unassigned');
        recordBtn.textContent = language.strShortcutRecording;

        const onKeyDown = async (e) => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            if (e.keyCode === 27 || e.key === 'Escape') {
                stopShortcutRecording();
                updateShortcutUi(previousRecord);
                return;
            }

            if ((e.keyCode === 8 || e.keyCode === 46) &&
                !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
                stopShortcutRecording();
                await applyShortcutBinding(null, { saveOnSuccess: true, notifyOnConflict: false });
                return;
            }

            // Modifier-only press: show live preview while waiting for main key
            if (MODIFIER_ONLY_KEYCODES.has(e.keyCode) ||
                e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') {
                const preview = [];
                if (e.ctrlKey) preview.push('Ctrl');
                if (e.altKey) preview.push('Alt');
                if (e.shiftKey) preview.push('Shift');
                if (e.metaKey) preview.push('Meta');
                if (preview.length > 0) recordBtn.textContent = `${preview.join(' + ')} + …`;
                return;
            }

            const raw = KC.fromEvent(e);
            if (!raw) return;

            stopShortcutRecording();
            await applyShortcutBinding(raw, {
                saveOnSuccess: true,
                notifyOnConflict: true,
                preserveSavedOnConflict: false,
                fallbackRecord: previousRecord
            });
        };

        const onOutsidePointer = (e) => {
            if (recordBtn.contains(e.target)) return;
            stopShortcutRecording();
            updateShortcutUi(previousRecord);
        };

        window.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('mousedown', onOutsidePointer, true);
        activeRecordCleanup = () => {
            window.removeEventListener('keydown', onKeyDown, true);
            document.removeEventListener('mousedown', onOutsidePointer, true);
        };
    }

    // ─── Scripts Sidebar Tab (wme-ui contract) ───────────────────────────────
    function loadUiState() {
        try {
            const raw = localStorage.getItem(UI_STATE_STORAGE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch (e) {
            return {};
        }
    }

    function saveUiState(state) {
        try {
            localStorage.setItem(UI_STATE_STORAGE_KEY, JSON.stringify(state));
        } catch (e) { /* ignore quota errors */ }
    }

    function injectSidebarStyles() {
        if (document.getElementById('wme-ps-sidebar-styles')) return;
        const style = document.createElement('style');
        style.id = 'wme-ps-sidebar-styles';
        style.textContent = `
            .wme-ps-panel {
                box-sizing: border-box;
                padding: var(--space-xs, 4px);
                font-family: inherit;
                font-size: 11px;
                line-height: 1.45;
                color: var(--content_default, #333333);
            }
            .wme-ps-panel *, .wme-ps-panel *::before, .wme-ps-panel *::after {
                box-sizing: border-box;
            }
            .wme-ps-panel .wme-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                padding: 7px 9px;
                margin-bottom: var(--space-s, 8px);
                border-radius: 6px;
                background: linear-gradient(135deg, #DC143C 0%, #7d0b22 100%);
                color: #fff;
            }
            .wme-ps-panel .wme-header-title {
                flex: 1 1 auto;
                min-width: 0;
                font-size: 12px;
                font-weight: 700;
                letter-spacing: 0.3px;
                color: #fff;
                text-decoration: none;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .wme-ps-panel .wme-header-title:hover {
                text-decoration: underline;
            }
            .wme-ps-panel .wme-header-version {
                flex: none;
                font-size: 9px;
                font-weight: 500;
                color: rgba(255, 255, 255, 0.9);
            }
            .wme-ps-panel .wme-card {
                padding: 6px 8px;
                margin-bottom: var(--space-s, 8px);
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 6px;
                background: var(--background_default, #ffffff);
            }
            .wme-ps-panel .wme-card-header {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 5px 7px;
                margin-bottom: 6px;
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                border-left: 3px solid #29B6F6;
                cursor: pointer;
                user-select: none;
            }
            .wme-ps-panel .wme-card-header:hover .wme-card-title {
                text-decoration: underline;
            }
            .wme-ps-panel .wme-card-header:focus-visible {
                outline: 2px solid var(--primary, #0073e6);
                outline-offset: 2px;
            }
            .wme-ps-panel .wme-caret {
                flex: none;
                width: 9px;
                text-align: center;
                font-size: 10px;
                line-height: 1;
                color: #29B6F6;
            }
            .wme-ps-panel .wme-card-title {
                flex: 1 1 auto;
                min-width: 0;
                font-size: 10px;
                font-weight: 700;
                letter-spacing: 0.5px;
                text-transform: uppercase;
                color: var(--content_p1, #202124);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .wme-ps-panel .wme-card-count {
                flex: none;
                padding: 1px 6px;
                border-radius: 10px;
                background: var(--surface_variant, #f0f1f3);
                font-size: 9px;
                font-weight: 600;
                color: var(--content_p2, #5f6368);
            }
            .wme-ps-panel .wme-card-collapsed > .wme-card-header {
                margin-bottom: 0;
            }
            .wme-ps-panel .wme-card-collapsed > .wme-card-body {
                display: none;
            }
            .wme-ps-panel .wme-ps-field-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: var(--space-s, 8px);
                margin-bottom: var(--space-xs, 4px);
            }
            .wme-ps-panel .wme-ps-field-label {
                flex: 1 1 auto;
                min-width: 0;
                margin: 0;
                font-size: 11px;
                font-weight: 600;
                color: var(--content_p1, #202124);
            }
            .wme-ps-panel .wme-ps-field-row > select.wme-ps-select {
                flex: 0 0 92px;
                height: 26px !important;
                padding: 2px 6px !important;
                margin: 0 !important;
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                color: var(--content_p1, #202124);
                font-family: inherit;
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                accent-color: var(--primary, #0073e6);
            }
            .wme-ps-panel .wme-ps-field-row > select.wme-ps-select:focus-visible {
                outline: 2px solid var(--primary, #0073e6);
                outline-offset: 1px;
            }
            .wme-ps-panel .wme-ps-hint {
                margin: 4px 0 0;
                font-size: 10px;
                line-height: 1.35;
                color: var(--content_p2, #5f6368);
            }
            .wme-ps-panel .wme-ps-shortcut-controls {
                display: flex;
                align-items: center;
                gap: var(--space-xs, 4px);
                margin-top: 4px;
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-key-btn {
                flex: 1 1 auto;
                min-width: 0;
                height: 26px !important;
                padding: 0 8px !important;
                margin: 0 !important;
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                color: var(--content_p1, #202124);
                font-family: inherit;
                font-size: 11px;
                font-weight: 600;
                text-align: center;
                cursor: pointer;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-key-btn:hover {
                background: var(--surface_variant, #f0f1f3);
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-key-btn.is-unassigned {
                font-weight: 500;
                font-style: italic;
                color: var(--content_p2, #5f6368);
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-key-btn.is-recording {
                border-color: var(--primary, #0073e6);
                background: var(--primary, #0073e6);
                color: var(--on_primary, #ffffff);
                font-style: normal;
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-key-btn:focus-visible,
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-clear-btn:focus-visible {
                outline: 2px solid var(--primary, #0073e6);
                outline-offset: 1px;
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-clear-btn {
                flex: 0 0 26px;
                width: 26px !important;
                height: 26px !important;
                padding: 0 !important;
                margin: 0 !important;
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                color: var(--content_p2, #5f6368);
                font-family: inherit;
                font-size: 11px;
                line-height: 1;
                cursor: pointer;
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-clear-btn:hover:not(:disabled) {
                background: #E57373;
                border-color: #D32F2F;
                color: #fff;
            }
            .wme-ps-panel .wme-ps-shortcut-controls > button.wme-ps-clear-btn:disabled {
                opacity: 0.4;
                cursor: not-allowed;
            }
            .wme-ps-panel .wme-ps-guide-box {
                padding: 6px 8px;
                margin-bottom: 6px;
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                border-left: 3px solid #29B6F6;
            }
            .wme-ps-panel .wme-ps-guide-box:last-child {
                margin-bottom: 0;
            }
            .wme-ps-panel .wme-ps-guide-heading {
                margin: 0 0 3px;
                font-size: 11px;
                font-weight: 700;
                color: var(--content_p1, #202124);
            }
            .wme-ps-panel .wme-ps-guide-steps {
                margin: 0;
                padding-left: 15px;
                font-size: 10px;
                line-height: 1.4;
                color: var(--content_default, #333333);
            }
            .wme-ps-panel .wme-ps-guide-steps li {
                margin-bottom: 2px;
            }
            .wme-ps-panel .wme-ps-guide-steps li:last-child {
                margin-bottom: 0;
            }
        `;
        document.head.appendChild(style);
    }

    function buildCollapsibleCard({ cardKey, title, badgeId, badgeText, uiState }) {
        const isCollapsed = Boolean(uiState[cardKey]);

        const card = document.createElement('div');
        card.className = isCollapsed ? 'wme-card wme-card-collapsed' : 'wme-card';

        const header = document.createElement('div');
        header.className = 'wme-card-header';
        header.setAttribute('role', 'button');
        header.setAttribute('tabindex', '0');
        header.setAttribute('aria-expanded', String(!isCollapsed));

        const caret = document.createElement('span');
        caret.className = 'wme-caret';
        caret.textContent = isCollapsed ? '▸' : '▾';

        const titleEl = document.createElement('span');
        titleEl.className = 'wme-card-title';
        titleEl.textContent = title;

        header.appendChild(caret);
        header.appendChild(titleEl);

        if (badgeId) {
            const badge = document.createElement('span');
            badge.className = 'wme-card-count';
            badge.id = badgeId;
            badge.textContent = badgeText || '';
            header.appendChild(badge);
        }

        const body = document.createElement('div');
        body.className = 'wme-card-body';

        const toggleCard = () => {
            const nextCollapsed = !card.classList.contains('wme-card-collapsed');
            card.classList.toggle('wme-card-collapsed', nextCollapsed);
            caret.textContent = nextCollapsed ? '▸' : '▾';
            header.setAttribute('aria-expanded', String(!nextCollapsed));
            const latestState = loadUiState();
            latestState[cardKey] = nextCollapsed;
            saveUiState(latestState);
        };

        header.addEventListener('click', toggleCard);
        header.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleCard();
            }
        });

        card.appendChild(header);
        card.appendChild(body);
        return { card, body };
    }

    async function initSidebarTab() {
        try {
            const { tabLabel, tabPane } = await sdk.Sidebar.registerScriptTab();
            sidebarTabPane = tabPane;

            const isBeta = /beta/i.test(scriptName);
            tabLabel.textContent = isBeta ? 'PS🅱️' : 'PS🛣️';
            tabLabel.title = `${scriptName} v${scriptVersion}`;

            injectSidebarStyles();

            const uiState = loadUiState();
            const currentDist = getSelectedDistance();
            const currentHeldKeys = await getRegisteredShortcutKeys();
            const currentShortcutText = formatShortcutDisplay(currentHeldKeys);

            const panel = document.createElement('div');
            panel.className = 'wme-script-panel wme-ps-panel';

            // 1. Script heading (crimson house gradient)
            const header = document.createElement('div');
            header.className = 'wme-header';

            const titleLink = document.createElement('a');
            titleLink.className = 'wme-header-title';
            titleLink.href = scriptPageUrl;
            titleLink.target = '_blank';
            titleLink.rel = 'noopener noreferrer';
            titleLink.textContent = scriptName;
            titleLink.title = `${scriptName} — open script page`;

            const versionSpan = document.createElement('span');
            versionSpan.className = 'wme-header-version';
            versionSpan.textContent = `v${scriptVersion}`;

            header.appendChild(titleLink);
            header.appendChild(versionSpan);
            panel.appendChild(header);

            // 2. Parallel Distance card (synced two-way with segment edit panel)
            const distCard = buildCollapsibleCard({
                cardKey: 'distance',
                title: 'Parallel Distance',
                badgeId: 'wme-ps-distance-badge',
                badgeText: `${currentDist} ${language.strMeters}`,
                uiState
            });

            const distRow = document.createElement('div');
            distRow.className = 'wme-ps-field-row';

            const distLabel = document.createElement('label');
            distLabel.className = 'wme-ps-field-label';
            distLabel.setAttribute('for', 'wme-ps-distance-select');
            distLabel.textContent = 'Gap between carriageways';

            const distSelect = document.createElement('select');
            distSelect.className = 'wme-ps-select';
            distSelect.id = 'wme-ps-distance-select';
            for (const val of DISTANCE_OPTIONS) {
                const opt = document.createElement('option');
                opt.value = String(val);
                opt.textContent = `${val} ${language.strMeters}`;
                distSelect.appendChild(opt);
            }
            distSelect.value = String(currentDist);
            distSelect.addEventListener('change', () => {
                setSelectedDistance(distSelect.value);
            });

            const distHint = document.createElement('p');
            distHint.className = 'wme-ps-hint';
            distHint.textContent = 'Shared by both Split Segments and Make Parallel, and synced live with the segment edit panel.';

            distRow.appendChild(distLabel);
            distRow.appendChild(distSelect);
            distCard.body.appendChild(distRow);
            distCard.body.appendChild(distHint);
            panel.appendChild(distCard.card);

            // 3. Keyboard Shortcut card (inline recorder + WME Keyboard Shortcuts sync)
            const scCard = buildCollapsibleCard({
                cardKey: 'shortcut',
                title: 'Keyboard Shortcut',
                badgeId: 'wme-ps-shortcut-badge',
                badgeText: currentShortcutText || language.strShortcutBadgeNone,
                uiState
            });

            const scTitle = document.createElement('div');
            scTitle.className = 'wme-ps-field-label';
            scTitle.textContent = 'Smart Action (Split / Make Parallel)';

            const scControls = document.createElement('div');
            scControls.className = 'wme-ps-shortcut-controls';

            const recordBtn = document.createElement('button');
            recordBtn.type = 'button';
            recordBtn.id = 'wme-ps-shortcut-record';
            recordBtn.className = currentShortcutText ? 'wme-ps-key-btn' : 'wme-ps-key-btn is-unassigned';
            recordBtn.textContent = currentShortcutText || language.strShortcutUnassigned;
            recordBtn.addEventListener('click', () => startShortcutRecording(recordBtn));

            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.id = 'wme-ps-shortcut-clear';
            clearBtn.className = 'wme-ps-clear-btn';
            clearBtn.title = 'Clear shortcut';
            clearBtn.textContent = '✕';
            clearBtn.disabled = !currentShortcutText;
            clearBtn.addEventListener('click', async () => {
                stopShortcutRecording();
                await applyShortcutBinding(null, { saveOnSuccess: true, notifyOnConflict: false });
            });

            const scHint = document.createElement('p');
            scHint.className = 'wme-ps-hint';
            scHint.textContent = 'Click above to record keys (Backspace/Delete clears, Esc cancels), or set it in WME Keyboard Shortcuts. Automatically runs Split or Make Parallel based on your selection.';

            scControls.appendChild(recordBtn);
            scControls.appendChild(clearBtn);
            scCard.body.appendChild(scTitle);
            scCard.body.appendChild(scControls);
            scCard.body.appendChild(scHint);
            panel.appendChild(scCard.card);

            // 4. How to Use card (brief instructions for both functionalities)
            const guideCard = buildCollapsibleCard({
                cardKey: 'guide',
                title: 'How to Use',
                badgeId: null,
                badgeText: '',
                uiState
            });

            const splitBox = document.createElement('div');
            splitBox.className = 'wme-ps-guide-box';
            splitBox.innerHTML = `
                <div class="wme-ps-guide-heading">1. Split the segments</div>
                <ol class="wme-ps-guide-steps">
                    <li>Select <strong>1 or more connected two-way</strong> drivable segments (equal lanes on both sides).</li>
                    <li>Pick the gap distance (${DISTANCE_OPTIONS[0]}–${DISTANCE_OPTIONS[DISTANCE_OPTIONS.length - 1]} m) and click <strong>Split the segments</strong> or press the shortcut.</li>
                    <li>Auto-detects LHT/RHT driving side; always verify junction turns after multi-segment splits.</li>
                </ol>
            `;

            const parallelBox = document.createElement('div');
            parallelBox.className = 'wme-ps-guide-box';
            parallelBox.innerHTML = `
                <div class="wme-ps-guide-heading">2. Make it parallel</div>
                <ol class="wme-ps-guide-steps">
                    <li>Select <strong>2 or more one-way</strong> drivable segments.</li>
                    <li>Click <strong>Make it parallel</strong> (or press the shortcut), then draw a guide line extending ≥${GUIDE_CLEARANCE_M} m past both ends (<strong>Esc</strong> cancels).</li>
                    <li>Confirm to reshape and align the carriageways smoothly to the guide curve at the chosen gap.</li>
                </ol>
            `;

            guideCard.body.appendChild(splitBox);
            guideCard.body.appendChild(parallelBox);
            panel.appendChild(guideCard.card);

            tabPane.innerHTML = '';
            tabPane.appendChild(panel);

            // Refresh UI when user clicks the tab label or finishes closing WME's Shortcuts modal
            tabLabel.addEventListener('click', () => {
                syncDistanceUi();
                syncShortcutFromSdk();
            });
            const scheduleVisibleShortcutSync = () => {
                if (isRecordingShortcut || !sidebarTabPane || sidebarTabPane.offsetParent === null) return;
                clearTimeout(shortcutSyncTimer);
                shortcutSyncTimer = setTimeout(() => { syncShortcutFromSdk(); }, 150);
            };
            document.addEventListener('mouseup', scheduleVisibleShortcutSync);
            document.addEventListener('keyup', scheduleVisibleShortcutSync);
        } catch (err) {
            console.error(`${scriptName} failed to register Scripts sidebar tab:`, err);
        }
    }

    // ─── Selection handler ───────────────────────────────────────────────────
    function onSelectionChanged() {
        const seq = ++selectionSeq;
        setTimeout(async () => {
            if (seq !== selectionSeq) return;
            const selection = await sdk.Editing.getSelection();
            if (seq !== selectionSeq) return;
            if (selection && selection.objectType === 'segment') {
                myTimer();
                await insertButtons(selection, seq);
            }
        }, 300);
    }

    // ─── myTimer: inject A→B / B→A direction copy buttons ───────────────────
    function myTimer() {
        if (document.getElementById('signsroad')) return;

        const signsroad = document.createElement('div');
        signsroad.id = 'signsroad';

        const btnAB = document.createElement('button');
        btnAB.innerHTML = 'A->B';
        btnAB.id = 'btnAB';
        btnAB.style.cssText = 'height: 20px;font-size:11px';
        btnAB.onclick = async function () {
            const selection = await sdk.Editing.getSelection();
            if (!selection || selection.objectType !== 'segment' || selection.ids.length === 0) return;
            const segId = selection.ids[0];
            const [seg, center] = await Promise.all([
                sdk.DataModel.Segments.getById({ segmentId: segId }),
                sdk.Map.getMapCenter()
            ]);
            if (!seg || !seg.isAtoB) return;  // isAtoB = fwdDirection only
            const text = center.lon.toFixed(6) + ',' + center.lat.toFixed(6) +
                '|' + segId + '|TRUE|' + seg.fromNodeId + '|' + seg.toNodeId;
            GM_setClipboard(text);
        };

        const btnBA = document.createElement('button');
        btnBA.innerHTML = 'B->A';
        btnBA.id = 'btnBA';
        btnBA.style.cssText = 'height: 20px;font-size:11px';
        btnBA.onclick = async function () {
            const selection = await sdk.Editing.getSelection();
            if (!selection || selection.objectType !== 'segment' || selection.ids.length === 0) return;
            const segId = selection.ids[0];
            const [seg, center] = await Promise.all([
                sdk.DataModel.Segments.getById({ segmentId: segId }),
                sdk.Map.getMapCenter()
            ]);
            if (!seg || !seg.isBtoA) return;  // isBtoA = revDirection only
            const text = center.lon.toFixed(6) + ',' + center.lat.toFixed(6) +
                '|' + segId + '|FALSE|' + seg.toNodeId + '|' + seg.fromNodeId;
            GM_setClipboard(text);
        };

        const divDirectionBtns = document.createElement('div');
        divDirectionBtns.id = 'divDirectionBtns';
        divDirectionBtns.appendChild(btnAB);
        divDirectionBtns.appendChild(btnBA);

        const divLandmarkScript = document.createElement('div');
        divLandmarkScript.id = 'divLandmarkScript';
        divLandmarkScript.style.cssText = 'float:left;';
        divLandmarkScript.appendChild(signsroad);
        divLandmarkScript.appendChild(divDirectionBtns);

        const editGeneral = document.querySelector('div #segment-edit-general');
        if (editGeneral) {
            editGeneral.prepend(divLandmarkScript);
            divDirectionBtns.style.display = 'none';
        }
    }

    // ─── insertButtons: inject split segment and make-parallel UI ────────────
    async function insertButtons(selectionArg, seq) {
        const selection = selectionArg ?? await sdk.Editing.getSelection();
        if (!selection || selection.objectType !== 'segment' || selection.ids.length === 0) return;

        const segments = await Promise.all(
            selection.ids.map((segId) => sdk.DataModel.Segments.getById({ segmentId: segId }))
        );
        if (seq !== undefined && seq !== selectionSeq) return;

        const { canSplit, canMakeParallel } = evaluateSegmentSelection(segments);

        if (!canSplit && !canMakeParallel) return;

        // ── Create shared container (once) ──────────────────────────────────
        if (document.getElementById('split-segment') === null) {
            const strMeters = language.strMeters;
            const currentDist = getSelectedDistance();

            const selSegmentsDistance = document.createElement('wz-select');
            selSegmentsDistance.id = 'segmentsDistance';
            selSegmentsDistance.setAttribute('data-type', 'numeric');
            selSegmentsDistance.setAttribute('value', String(currentDist));
            selSegmentsDistance.style.cssText = 'width: 45%;float:left;';

            for (const val of DISTANCE_OPTIONS) {
                const opt = document.createElement('wz-option');
                opt.setAttribute('value', String(val));
                opt.textContent = `${val} ${strMeters}`;
                selSegmentsDistance.appendChild(opt);
            }

            const label = document.createElement('wz-label');
            label.textContent = language.strDistance;

            // Split button
            const btnSplit = document.createElement('wz-button');
            btnSplit.setAttribute('color', 'secondary');
            btnSplit.setAttribute('size', 'sm');
            btnSplit.id = 'btnSplitSegments';
            btnSplit.style.cssText = 'float:right;margin-top: 5px;';
            btnSplit.textContent = language.btnSplit;
            btnSplit.addEventListener('click', mainSplitSegments);

            // Make-parallel button
            const btnParallel = document.createElement('wz-button');
            btnParallel.setAttribute('color', 'secondary');
            btnParallel.setAttribute('size', 'sm');
            btnParallel.id = 'btnMakeParallel';
            btnParallel.style.cssText = 'float:right;margin-top: 5px;margin-left: 4px;';
            btnParallel.textContent = language.btnMakeParallel;
            btnParallel.addEventListener('click', onMakeParallelClick);

            const divGroup1 = document.createElement('div');
            divGroup1.appendChild(label);
            divGroup1.appendChild(selSegmentsDistance);
            divGroup1.appendChild(btnSplit);
            divGroup1.appendChild(btnParallel);

            const cnt = document.createElement('div');
            cnt.id = 'split-segment';
            cnt.className = 'form-group';
            cnt.style.cssText = 'display: flex;';
            cnt.appendChild(divGroup1);

            const attrForm = document.querySelector('#segment-edit-general .attributes-form');
            if (attrForm) attrForm.insertAdjacentElement('afterend', cnt);

            selSegmentsDistance.addEventListener('change', function () {
                if (!isSyncingDistance) setSelectedDistance(selSegmentsDistance.value);
            });
        } else {
            // Keep segment panel dropdown synced if user changed distance in the sidebar tab
            const saved = localStorage.getItem(DISTANCE_STORAGE_KEY);
            if (saved !== null) syncDistanceUi(parseFloat(saved));
        }

        // ── Toggle button visibility ────────────────────────────────────────
        const splitBtn = document.getElementById('btnSplitSegments');
        const parallelBtn = document.getElementById('btnMakeParallel');
        if (splitBtn) splitBtn.style.display = canSplit ? '' : 'none';
        if (parallelBtn) parallelBtn.style.display = canMakeParallel ? '' : 'none';
        setActionButtonsDisabled(isRunning);
    }

    // ─── orderSegments: sort selected segment IDs from one end to the other ───
    async function orderSegments(selectedIdsArg) {
        let selectedIds = selectedIdsArg;
        if (!selectedIds) {
            const selection = await sdk.Editing.getSelection();
            if (!selection || selection.objectType !== 'segment') return [];
            selectedIds = selection.ids;
        }
        log(`${scriptName} orderSegments: total selected =`, selectedIds.length, 'ids =', selectedIds);

        const loadedSegs = await Promise.all(
            selectedIds.map((segId) => sdk.DataModel.Segments.getById({ segmentId: segId }))
        );
        const segById = new Map();
        for (let idx = 0; idx < selectedIds.length; idx++) {
            segById.set(selectedIds[idx], loadedSegs[idx]);
        }

        const nodeOccurrences = [];
        for (const segId of selectedIds) {
            const seg = segById.get(segId);
            if (!seg) { log(`${scriptName} orderSegments: segment not found in model:`, segId); continue; }
            log(`${scriptName} orderSegments: seg ${segId} fromNode=${seg.fromNodeId} toNode=${seg.toNodeId}`);
            if (nodeOccurrences.length > 0) {
                let fromExists = false;
                let toExists = false;
                for (const entry of nodeOccurrences) {
                    if (entry[0] === seg.fromNodeId) { entry[1] = 2; fromExists = true; }
                    if (entry[0] === seg.toNodeId)   { entry[1] = 2; toExists = true; }
                }
                if (!fromExists) nodeOccurrences.push([seg.fromNodeId, 1]);
                if (!toExists)   nodeOccurrences.push([seg.toNodeId, 1]);
            } else {
                nodeOccurrences.push([seg.fromNodeId, 1]);
                nodeOccurrences.push([seg.toNodeId, 1]);
            }
        }
        log(`${scriptName} orderSegments: node occurrence map =`, nodeOccurrences);

        let nextNodeId = null;
        for (const entry of nodeOccurrences) {
            if (entry[1] === 1) { nextNodeId = entry[0]; break; }
        }
        log(`${scriptName} orderSegments: start node =`, nextNodeId);

        if (nextNodeId === null) {
            // Circular selection or disconnected — fall back to original order
            log(`${scriptName} orderSegments: no endpoint node found (circular?), using original order`);
            return [...selectedIds];
        }

        const orderedSegIds = [];
        const remaining = new Set(selectedIds);
        let loopGuard = 0;
        while (remaining.size > 0 && loopGuard < selectedIds.length * 2) {
            loopGuard++;
            let found = false;
            for (const segId of remaining) {
                const seg = segById.get(segId);
                if (!seg) { remaining.delete(segId); found = true; break; }
                if (seg.fromNodeId === nextNodeId) {
                    log(`${scriptName} orderSegments: placed seg ${segId} (fromNode match, next=${seg.toNodeId})`);
                    orderedSegIds.push(segId);
                    nextNodeId = seg.toNodeId;
                    remaining.delete(segId);
                    found = true;
                    break;
                } else if (seg.toNodeId === nextNodeId) {
                    log(`${scriptName} orderSegments: placed seg ${segId} (toNode match, next=${seg.fromNodeId})`);
                    orderedSegIds.push(segId);
                    nextNodeId = seg.fromNodeId;
                    remaining.delete(segId);
                    found = true;
                    break;
                }
            }
            if (!found) {
                log(`${scriptName} orderSegments: chain broken at node`, nextNodeId, '— remaining unplaced:', [...remaining]);
                break;
            }
        }
        log(`${scriptName} orderSegments: result =`, orderedSegIds);
        return orderedSegIds;
    }

    // ─── mainSplitSegments: entry point for split button ─────────────────────
    async function mainSplitSegments() {
        if (isRunning) return;
        if (!(await sdk.Editing.isEditingAllowed())) {
            WazeToastr.Alerts.error(scriptName, language.strEditingNotAllowed);
            return;
        }
        const selection = await sdk.Editing.getSelection();
        if (!selection || selection.objectType !== 'segment' || selection.ids.length === 0) return;

        const selectedIds = [...selection.ids];
        if (selectedIds.length > 1) {
            WazeToastr.Alerts.confirm(
                scriptName,
                language.strSelMoreSeg,
                function () { executeSplit(selectedIds); },
                function () { return; },
                "Continue",
                "Cancel"
            );
            return;
        }
        await executeSplit(selectedIds);
    }

    // ─── executeSplit: core split logic (100% pure async WME SDK) ────────────
    // Phase 1 splits each segment in chain order, computes parallel carriageway
    // geometries, and aligns interior junction endpoints onto the exact shared
    // junction coordinate. Phase 2 connects each interior carriageway pair via
    // sdk.DataModel.Segments.connectSegments and enables turns at editable nodes
    // via sdk.DataModel.Nodes.allowNodeTurns.
    async function executeSplit(selectedIdsArg) {
        if (isRunning) return;
        if (!(await sdk.Editing.isEditingAllowed())) {
            WazeToastr.Alerts.error(scriptName, language.strEditingNotAllowed);
            return;
        }

        const distance = getSelectedDistance();
        log(`${scriptName} executeSplit start — distance:`, distance);

        isRunning = true;
        setActionButtonsDisabled(true);

        try {
            last_node_A = null;
            last_node_B = null;
            last_coord_left_first = null;
            last_coord_left_last = null;
            last_coord_right_first = null;
            last_coord_right_last = null;

            const currentSelection = selectedIdsArg
                ? { ids: selectedIdsArg }
                : await sdk.Editing.getSelection();
            const rawIds = currentSelection?.ids ?? [];
            const orderedSegIds = await orderSegments(rawIds);
            log(`${scriptName} executeSplit: ordered segment IDs =`, orderedSegIds,
                '(', orderedSegIds.length, 'of', rawIds.length, 'selected)');

            if (orderedSegIds.length === 0) {
                log(`${scriptName} executeSplit: nothing to split`);
                return;
            }

            // Lazy traffic-side detection — use first segment for accurate per-segment address lookup.
            await detectTrafficSide(orderedSegIds[0]);
            log(`${scriptName} executeSplit: isLeftHandTraffic =`, isLeftHandTraffic);

            const isMultiSeg = orderedSegIds.length > 1;
            const unsavedBefore = await sdk.Editing.getUnsavedChangesCount();

            let produced;
            try {
                produced = await executeSplitMutations(orderedSegIds, distance, isMultiSeg);
            } catch (ex) {
                console.error(`${scriptName} executeSplit failed — rolling back:`, ex);
                await rollbackToUnsavedCount(unsavedBefore);
                WazeToastr.Alerts.error(scriptName, language.strSplitFailed);
                return;
            }

            const { leftSegIds: splitLeft, rightSegIds: splitRight } = produced;
            log(`${scriptName} executeSplit done — left segs:`, splitLeft, '/ right segs:', splitRight);
            if (splitLeft.length > 0) {
                WazeToastr.Alerts.success(
                    scriptName,
                    `Successfully split ${splitLeft.length} segment${splitLeft.length > 1 ? 's' : ''} with ${distance}m gap!`
                );
            }
        } finally {
            isRunning = false;
            setActionButtonsDisabled(false);
        }
    }

    // ─── executeSplitMutations: the mutation phase of executeSplit ───────────
    // Mutates the map sequentially via async WME SDK calls and returns the
    // produced segment IDs; shares module-level split state (last_node_A/B and
    // the coord caches) with its caller while guarded by `isRunning`.
    async function executeSplitMutations(orderedSegIds, distance, isMultiSeg) {
        // Move a carriageway's junction-side endpoint onto the exact junction coordinate.
        // Without this:
        // 1) On a bend, the previous carriageway keeps its own natural offset endpoint,
        //    leaving the previous carriageway and new segment disagreeing on the junction.
        // 2) Segments.connectSegments throws InvalidStateError unless both segments share
        //    a common endpoint coordinate, so sub-millimetre float differences are updated too.
        async function pullCarriagewayEnd(segmentId, sdkSeg, pointCoord, refCoord, label) {
            if (!sdkSeg || !pointCoord || !refCoord) return;
            const coords = sdkSeg.geometry.coordinates.map(c => [...c]);
            const idx = nearestEndIndex(coords, refCoord).index;
            if (coords[idx][0] === pointCoord[0] && coords[idx][1] === pointCoord[1]) return;

            const oldCoord = [...coords[idx]];
            const endNodeId = idx === 0 ? sdkSeg.fromNodeId : sdkSeg.toNodeId;

            // Segments.updateSegment updates the segment geometry without moving an
            // existing dead-end node; Segments.connectSegments then reuses that node at
            // its old coordinate, causing Descartes save error 705 ("segment is connected
            // to node, but has a different coordinate at edge"). Move the dead-end node
            // first (only when it belongs solely to this segment), then ensure the
            // segment's edge coordinate matches exactly.
            if (endNodeId != null) {
                const endNode = await sdk.DataModel.Nodes.getById({ nodeId: endNodeId });
                const attached = endNode?.connectedSegmentIds ?? [];
                if (endNode && (attached.length === 0 || (attached.length === 1 && attached[0] === segmentId))) {
                    await sdk.DataModel.Nodes.moveNode({
                        id: endNodeId,
                        geometry: { type: 'Point', coordinates: [...pointCoord] }
                    });
                }
            }

            const midSeg = await sdk.DataModel.Segments.getById({ segmentId });
            const midCoords = (midSeg?.geometry?.coordinates ?? coords).map(c => [...c]);
            if (midCoords[idx][0] !== pointCoord[0] || midCoords[idx][1] !== pointCoord[1]) {
                midCoords[idx] = [...pointCoord];
                await sdk.DataModel.Segments.updateSegment({
                    segmentId,
                    geometry: { type: 'LineString', coordinates: midCoords }
                });
            }

            const afterSeg = await sdk.DataModel.Segments.getById({ segmentId });
            const afterCoord = afterSeg?.geometry?.coordinates?.[idx];
            const afterNodeId = idx === 0 ? afterSeg?.fromNodeId : afterSeg?.toNodeId;
            const exactMatch = Boolean(afterCoord && afterCoord[0] === pointCoord[0] && afterCoord[1] === pointCoord[1]);
            log(
                `${scriptName} junction ${label}: pulled prev carriageway ${segmentId} end #${idx} ` +
                `(${JSON.stringify(oldCoord)} → ${JSON.stringify(pointCoord)}; ` +
                `stored=${JSON.stringify(afterCoord)}, exact=${exactMatch}, ` +
                `endNode: ${endNodeId} → ${afterNodeId})`
            );
            if (!exactMatch) {
                console.warn(
                    `${scriptName} junction ${label}: pullCarriagewayEnd MISMATCH on seg ${segmentId} end #${idx} — ` +
                    `wanted ${JSON.stringify(pointCoord)}, model kept ${JSON.stringify(afterCoord)}`
                );
            }
        }

        const leftSegIds = [];
        const rightSegIds = [];
        let connMode = null;

        // Collect all interior carriageway pairs for Phase 2 connection once every
        // split and endpoint alignment in Phase 1 is complete.
        const connectionsToMake = [];

        for (let i = 0; i < orderedSegIds.length; i++) {
            const idsegment = orderedSegIds[i];
            const segment = await sdk.DataModel.Segments.getById({ segmentId: idsegment });
            if (!segment) {
                log(`${scriptName} executeSplit: segment not found in model (may already be split):`, idsegment);
                continue;
            }

            // Determine how this segment connects to the previous one (by shared node ID)
            if (last_node_A !== null && last_node_B !== null) {
                if (last_node_A === segment.toNodeId)   connMode = 'AB';
                if (last_node_B === segment.fromNodeId) connMode = 'BA';
                if (last_node_A === segment.fromNodeId) connMode = 'AA';
                if (last_node_B === segment.toNodeId)   connMode = 'BB';
                // connMode is only ever assigned, never cleared, so a pair that matches
                // none of the four silently reuses the PREVIOUS iteration's mode. That
                // would aim the endpoint adjustment (and the connectSegments point) at the
                // wrong end. Make it visible before deciding to skip the join instead.
                if (!['AB', 'BA', 'AA', 'BB'].includes(connMode)) {
                    console.warn(`${scriptName} connMode UNRESOLVED at i=${i} (seg ${idsegment}) — no node matches lastA=${last_node_A} lastB=${last_node_B} against from=${segment.fromNodeId} to=${segment.toNodeId}; reusing "${connMode}"`);
                }
            }

            log(`${scriptName} executeSplit: Segment ${i}: id=${idsegment} connMode=${connMode}  fromNode=${segment.fromNodeId} toNode=${segment.toNodeId}  lastA=${last_node_A} lastB=${last_node_B}`);

            if (connMode === 'AA' || connMode === 'BB') {
                last_node_A = segment.toNodeId;
                last_node_B = segment.fromNodeId;
            } else {
                last_node_A = segment.fromNodeId;
                last_node_B = segment.toNodeId;
            }

            // Where this segment's carriageways must meet the previous ones: the
            // intersection of the two offset lines, so both stay parallel and the node sits
            // on the shared junction node's perpendicular. Must be computed BEFORE the
            // split, because it needs this segment's ORIGINAL geometry, which
            // createSegments overwrites.
            let junctionSnap = null;
            if (i > 0 && isMultiSeg) {
                junctionSnap = await parallelJunctionSnap(
                    leftSegIds[leftSegIds.length - 1],
                    rightSegIds[rightSegIds.length - 1],
                    segment,
                    distance / 2
                );
            }

            const segments = await createSegments(segment, distance, connMode, junctionSnap);
            if (!segments) {
                log(`${scriptName} executeSplit: createSegments returned null for segment`, idsegment);
                continue;
            }
            log(`${scriptName} executeSplit: Segment ${i} split → left=${segments[0]} right=${segments[1]}`);
            log(`${scriptName} executeSplit: Coord cache after split:`,
                'L[0]:', JSON.stringify(last_coord_left_first),
                'L[-1]:', JSON.stringify(last_coord_left_last),
                'R[0]:', JSON.stringify(last_coord_right_first),
                'R[-1]:', JSON.stringify(last_coord_right_last));

            if (i > 0 && isMultiSeg) {
                const prevLeftId  = leftSegIds[leftSegIds.length - 1];
                const prevRightId = rightSegIds[rightSegIds.length - 1];

                // SDK: read junction coordinates from updated geometry — GeoJSON-native.
                // For BA/BB: curr-left first point; curr-right last point.
                // For AB/AA: curr-left last point; curr-right first point.
                const [prevLeftSdk, currLeftSdk, currRightSdk, prevRightSdk] = await Promise.all([
                    sdk.DataModel.Segments.getById({ segmentId: prevLeftId }),
                    sdk.DataModel.Segments.getById({ segmentId: segments[0] }),
                    sdk.DataModel.Segments.getById({ segmentId: segments[1] }),
                    sdk.DataModel.Segments.getById({ segmentId: prevRightId })
                ]);

                let leftCoord  = null;
                let rightCoord = null;

                if (currLeftSdk && currRightSdk) {
                    const leftCoords  = currLeftSdk.geometry.coordinates;
                    const rightCoords = currRightSdk.geometry.coordinates;
                    leftCoord  = { type: 'Point', coordinates: leftCoords[junctionIndex(leftCoords, connMode, true)] };
                    rightCoord = { type: 'Point', coordinates: rightCoords[junctionIndex(rightCoords, connMode, false)] };
                } else {
                    // Fallback to cached coords if SDK can't find the segment yet.
                    // These MUST be the previous segment's cached junction ends — the same
                    // values createSegments() copied into this geometry — so the selection
                    // has to follow junctionAtEnd() exactly.
                    log(`${scriptName} SDK segment not found for coord read, falling back to cache. left:`, segments[0], 'right:', segments[1]);
                    const atEnd = junctionAtEnd(connMode);
                    leftCoord  = { type: 'Point', coordinates: atEnd ? last_coord_left_first  : last_coord_left_last };
                    rightCoord = { type: 'Point', coordinates: atEnd ? last_coord_right_last : last_coord_right_first };
                }

                log(`${scriptName} connectSegments LEFT  coord=${JSON.stringify(leftCoord)}  segs: prev=${prevLeftId} curr=${segments[0]}`);
                log(`${scriptName} connectSegments RIGHT coord=${JSON.stringify(rightCoord)} segs: prev=${prevRightId} curr=${segments[1]}`);

                // Both carriageways must END on the exact same junction coordinate so
                // Segments.connectSegments sees a shared endpoint. createSegments already
                // wrote the new segment's end, so pull the previous carriageway's facing end
                // onto leftCoord/rightCoord (covering both junctionSnap and cache fallback).
                const leftTarget  = junctionSnap?.left  ?? leftCoord?.coordinates;
                const rightTarget = junctionSnap?.right ?? rightCoord?.coordinates;
                await pullCarriagewayEnd(prevLeftId,  prevLeftSdk,  leftTarget,  junctionSnap?.node ?? leftTarget,  'LEFT');
                await pullCarriagewayEnd(prevRightId, prevRightSdk, rightTarget, junctionSnap?.node ?? rightTarget, 'RIGHT');

                // Measure the placement AFTER the pull so the check sees the exact geometry
                // that will be handed to connectSegments.
                const [prevLeftAfter, currLeftAfter, prevRightAfter, currRightAfter] = await Promise.all([
                    sdk.DataModel.Segments.getById({ segmentId: prevLeftId }),
                    sdk.DataModel.Segments.getById({ segmentId: segments[0] }),
                    sdk.DataModel.Segments.getById({ segmentId: prevRightId }),
                    sdk.DataModel.Segments.getById({ segmentId: segments[1] })
                ]);
                logAddNodeCheck('LEFT',  leftCoord,  prevLeftAfter,  currLeftAfter);
                logAddNodeCheck('RIGHT', rightCoord, prevRightAfter, currRightAfter);

                // Where the node sits relative to the SHARED point, in the terms the map
                // shows: straight junctions must be perpendicular to it.
                logJunctionOffset('LEFT',  leftCoord,  junctionSnap?.node, prevLeftAfter,  currLeftAfter,  distance / 2);
                logJunctionOffset('RIGHT', rightCoord, junctionSnap?.node, prevRightAfter, currRightAfter, distance / 2);

                if (prevLeftAfter && currLeftAfter && leftCoord?.coordinates) {
                    connectionsToMake.push({
                        side: 'LEFT',
                        segmentIds: [prevLeftId, segments[0]],
                        point: leftCoord
                    });
                } else {
                    log(`${scriptName} connectSegments LEFT skipped — missing:`, { prevLeft: !!prevLeftAfter, currLeft: !!currLeftAfter, leftCoord });
                }
                if (prevRightAfter && currRightAfter && rightCoord?.coordinates) {
                    connectionsToMake.push({
                        side: 'RIGHT',
                        segmentIds: [prevRightId, segments[1]],
                        point: rightCoord
                    });
                } else {
                    log(`${scriptName} connectSegments RIGHT skipped — missing:`, { prevRight: !!prevRightAfter, currRight: !!currRightAfter, rightCoord });
                }
            }

            leftSegIds.push(segments[0]);
            rightSegIds.push(segments[1]);
        }

        // ── Phase 2: connect interior carriageway pairs via SDK connectSegments ──
        const connectedNodeIds = [];
        if (isMultiSeg) {
            log(`${scriptName} Connecting ${connectionsToMake.length} carriageway pair(s) via Segments.connectSegments`);
            for (const conn of connectionsToMake) {
                const nodeId = await sdk.DataModel.Segments.connectSegments({
                    segmentIds: conn.segmentIds,
                    point: conn.point
                });
                conn.nodeId = nodeId;
                if (nodeId != null) connectedNodeIds.push(nodeId);
            }

            // Confirm each connectSegments call attached both intended segments at the expected point.
            await verifyConnectedNodes(connectionsToMake);
        }

        // ── Phase 3: allow turns at all unique editable nodes of produced segments ──
        const targetNodeIds = new Set(connectedNodeIds);
        const producedSegIds = [...leftSegIds, ...rightSegIds];
        const producedSegs = await Promise.all(
            producedSegIds.map((segId) => sdk.DataModel.Segments.getById({ segmentId: segId }))
        );
        for (let k = 0; k < producedSegIds.length; k++) {
            const seg = producedSegs[k];
            if (!seg) {
                log(`${scriptName} allowNodeTurns: SDK segment missing for seg`, producedSegIds[k]);
                continue;
            }
            if (seg.fromNodeId != null) targetNodeIds.add(seg.fromNodeId);
            if (seg.toNodeId   != null) targetNodeIds.add(seg.toNodeId);
        }

        if (targetNodeIds.size === 0) {
            console.warn(`${scriptName} allowNodeTurns: none of the ${producedSegIds.length} produced segments exposed from/to node ids — turns were NOT touched`);
        } else {
            let allowedCount = 0;
            let skippedCount = 0;
            for (const nodeId of targetNodeIds) {
                try {
                    if (!(await sdk.DataModel.Nodes.canEditTurns({ nodeId }))) {
                        skippedCount++;
                        log(`${scriptName} allowNodeTurns: skipping node ${nodeId} (no turn-edit permission)`);
                        continue;
                    }
                    await sdk.DataModel.Nodes.allowNodeTurns({ nodeId, allow: true });
                    allowedCount++;
                } catch (turnEx) {
                    skippedCount++;
                    console.warn(`${scriptName} allowNodeTurns failed for node ${nodeId}:`, turnEx);
                }
            }
            log(`${scriptName} allowNodeTurns: enabled on ${allowedCount} node(s), skipped ${skippedCount} across ${producedSegIds.length} produced segments`);
        }

        return { leftSegIds, rightSegIds };
    }

    // ═══════════════════════════════════════════════════════════════════════
    //  "Make it parallel" feature
    // ═══════════════════════════════════════════════════════════════════════

    // ─── onMakeParallelClick: entry point — draw a guide line ────────────
    async function onMakeParallelClick() {
        if (isRunning) return;

        const [selection, drawingInProgress, editingAllowed] = await Promise.all([
            sdk.Editing.getSelection(),
            sdk.Editing.isDrawingInProgress(),
            sdk.Editing.isEditingAllowed()
        ]);
        if (!selection || selection.objectType !== 'segment' || selection.ids.length < 2) return;
        if (!editingAllowed) {
            WazeToastr.Alerts.error(scriptName, language.strEditingNotAllowed);
            return;
        }

        const distance = getSelectedDistance();
        if (!Number.isFinite(distance) || distance <= 0 || distance > MAX_PARALLEL_GAP_M) {
            WazeToastr.Alerts.error(scriptName, language.strMakeParallelBadDistance);
            return;
        }

        if (drawingInProgress) {
            WazeToastr.Alerts.error(scriptName, language.strDrawingInProgress);
            return;
        }

        const segmentIds = [...selection.ids];

        // Show brief guidance toastr before drawing
        WazeToastr.Alerts.info(scriptName, language.strMakeParallelGuide, false, false, 3000);

        try {
            const line = await sdk.Map.drawLine();
            onDrawLineFinished(line, segmentIds, distance);
        } catch (ex) {
            if (ex instanceof sdk.Errors.InvalidStateError) {
                // User cancelled drawing — ignore silently
                log(`${scriptName} Make parallel drawing cancelled`);
            } else {
                console.error(`${scriptName} Make parallel error:`, ex);
            }
        }
    }

    // ─── onDrawLineFinished: handle the drawn guide line ────────────────
    // Always confirm — even 2 segments is a destructive edit that is hard to
    // review afterwards, so a single code path always asks first.
    function onDrawLineFinished(line, segmentIds, distance) {
        WazeToastr.Alerts.confirm(
            scriptName,
            language.strMakeParallelConfirm.replace('{count}', segmentIds.length),
            function () { applyMakeParallel(line, segmentIds, distance); },
            function () { return; },
            "Continue",
            "Cancel"
        );
    }

    // ─── applyMakeParallel: validated async wrapper with undo rollback ────
    async function applyMakeParallel(line, segmentIds, distance) {
        if (isRunning) return;
        if (!Number.isFinite(distance) || distance <= 0 || distance > MAX_PARALLEL_GAP_M) {
            WazeToastr.Alerts.error(scriptName, language.strMakeParallelBadDistance);
            return;
        }
        if (!line?.coordinates || line.coordinates.length < 2) {
            WazeToastr.Alerts.error(scriptName, language.strMakeParallelFailed);
            return;
        }
        if (!(await sdk.Editing.isEditingAllowed())) {
            WazeToastr.Alerts.error(scriptName, language.strEditingNotAllowed);
            return;
        }

        isRunning = true;
        setActionButtonsDisabled(true);

        try {
            const unsavedBefore = await sdk.Editing.getUnsavedChangesCount();
            try {
                const applied = await applyMakeParallelCore(line, segmentIds, distance);
                // false = a pre-mutation validation path aborted; core already showed the reason.
                if (applied === false) return;

                const msg = language.strMakeParallelSuccess
                    .replace('{count}', segmentIds.length)
                    .replace('{plural}', segmentIds.length > 1 ? 's' : '')
                    .replace('{distance}', distance);
                WazeToastr.Alerts.success(scriptName, msg);
            } catch (ex) {
                console.error(`${scriptName} applyMakeParallel failed — rolling back:`, ex);
                await rollbackToUnsavedCount(unsavedBefore);
                WazeToastr.Alerts.error(scriptName, language.strMakeParallelFailed);
            }
        } finally {
            isRunning = false;
            setActionButtonsDisabled(false);
        }
    }

    // ─── applyMakeParallelCore: core logic — offset segments to be parallel ───
    // Strategy: compute segment geometries first (by slicing the offset guide
    // line), then derive node positions from the slice endpoints. This ensures
    // node and geometry are always in sync, preventing kinking on curves while
    // fully reshaping segments to follow the guide line's curvature.
    //   1. Validate the drawn guide line is longer than the segment span
    //   2. Determine which geometric side each segment is on
    //   3. Detect independent chains. If exactly 2 chains, assign opposite
    //      sides (one left, one right) so they spread outward from the guide
    //      line as a parallel pair.
    //   4. Make each chain internally consistent (force mixed-side segments
    //      within a chain to the chain's majority side). This prevents
    //      cross-side nodes inside a chain from collapsing both chains.
    //   5. Detect cross-side shared nodes. If any exist, force all segments
    //      to the majority side to prevent V-shaped kinks.
    //   6. Group by side, slice guide line → offset → per-segment slices,
    //      record node positions from slice endpoints.
    //   7. Place cross-side shared nodes on the guide line.
    //   8. Reconcile every geometry endpoint with its node position — WME
    //      treats node coordinates as authoritative, so the geometry written
    //      for a segment must end exactly on its nodes.
    //   9. Snapshot the full turn state at every affected node.
    //  10. Move all nodes, then update all segment geometries.
    //  11. Re-apply the snapshotted turn state.
    async function applyMakeParallelCore(line, segmentIds, distance) {
        const halfD = distance / 2;
        log(`========== ${scriptName} applyMakeParallel START ==========`);
        log(`${scriptName} Params: segmentIds=${JSON.stringify(segmentIds)}, distance=${distance}, halfD=${halfD}`);
        log(`${scriptName} Guide line coords: ${line.coordinates.length}`);

        // Read-only segment cache prefetched once via Promise.all for the pre-mutation
        // phase — keeps getSeg(id) synchronous across Steps 1–8. Cached objects may go
        // stale once mutations run, so anything read AFTER Step 10 calls getById directly.
        const segCache = new Map();
        const loadedSegments = await Promise.all(
            segmentIds.map((id) => sdk.DataModel.Segments.getById({ segmentId: id }))
        );
        for (let idx = 0; idx < segmentIds.length; idx++) {
            segCache.set(segmentIds[idx], loadedSegments[idx]);
        }
        const getSeg = (id) => segCache.get(id);
        // ── Node connectivity map ──────────────────────────────────────────
        const nodeSegments = new Map(); // nodeId → Set<segId>
        for (const segId of segmentIds) {
            const seg = getSeg(segId);
            if (!seg) {
                log(`${scriptName}   seg ${segId}: NOT FOUND in model`);
                continue;
            }
            log(`${scriptName}   seg ${segId}: fromNode=${seg.fromNodeId}, toNode=${seg.toNodeId}, coords=${JSON.stringify(seg.geometry.coordinates)}`);
            for (const nodeId of [seg.fromNodeId, seg.toNodeId]) {
                if (nodeId === null) continue;
                if (!nodeSegments.has(nodeId)) nodeSegments.set(nodeId, new Set());
                nodeSegments.get(nodeId).add(segId);
            }
        }
        log(`${scriptName} Node connectivity:`, JSON.stringify([...nodeSegments].map(([n, s]) => [n, [...s]])));

        // Drop repeated coordinates first: a zero-length edge leaves the offset's
        // bisector undefined and makes turf.bearing() return 0 for the pair, which
        // would corrupt both the offset and the side detection below.
        const lineCoords = dedupeCoords(line.coordinates);

        // Simplify the drawn line to reduce vertex count
        const guideCoords = turf.simplify(turf.lineString(lineCoords), {
            tolerance: 0.000001,
            highQuality: true
        }).geometry.coordinates;

        log(`${scriptName} After simplify: coords count=${guideCoords.length}`);
        log(`${scriptName} Guide coords (simplified):`, JSON.stringify(guideCoords));

        if (guideCoords.length < 2) {
            console.error(`${scriptName} guide line has too few coordinates`);
            WazeToastr.Alerts.error(scriptName, language.strMakeParallelFailed);
            return false;
        }

        const guideLine = turf.lineString(guideCoords);
        const guideLengthM = turf.length(guideLine, { units: 'meters' });
        log(`${scriptName} Guide line length: ${guideLengthM.toFixed(2)}m`);

        // ── Validate: guide line must be longer than the selected segments ──
        // Project each segment's first and last coordinate onto the guide line
        // and verify they clear the guide line's interior (not its tips).
        // nearestPointOnLine already returns the distance along the line as
        // properties.location (in KILOMETRES, independent of the units option),
        // so no lineSlice + length round-trip is needed per endpoint.
        const marginMeters = GUIDE_CLEARANCE_M;
        let minDistM = Infinity;
        let maxDistM = -Infinity;

        log(`${scriptName} Validation: projecting segment endpoints onto guide line...`);
        for (const segId of segmentIds) {
            const seg = getSeg(segId);
            if (!seg) continue;
            const coords = seg.geometry.coordinates;
            for (const coord of [coords[0], coords[coords.length - 1]]) {
                const nearest = turf.nearestPointOnLine(guideLine, turf.point(coord));
                const d = nearest.properties.location * 1000; // km → m
                log(`${scriptName}   seg ${segId} endpoint [${coord[0].toFixed(6)},${coord[1].toFixed(6)}] → projected [${nearest.geometry.coordinates[0].toFixed(6)},${nearest.geometry.coordinates[1].toFixed(6)}] (index=${nearest.properties.index}) → ${d.toFixed(2)}m from guide start`);
                if (d < minDistM) minDistM = d;
                if (d > maxDistM) maxDistM = d;
            }
        }
        log(`${scriptName} Validation: minDistM=${minDistM === Infinity ? 'N/A' : minDistM.toFixed(2)}m, maxDistM=${maxDistM === -Infinity ? 'N/A' : maxDistM.toFixed(2)}m, guideLengthM=${guideLengthM.toFixed(2)}m`);

        if (minDistM !== Infinity &&
            (minDistM < marginMeters || guideLengthM - maxDistM < marginMeters)) {
            console.error(`${scriptName} VALIDATION FAILED: earliest projection ${minDistM.toFixed(1)}m from start, ${(guideLengthM - maxDistM).toFixed(1)}m from end, margin ${marginMeters}m`);
            WazeToastr.Alerts.error(scriptName, language.strGuideTooShort.replace('{margin}', marginMeters));
            return false;
        }
        log(`${scriptName} Validation PASSED`);

        // Detect traffic side for log context
        await detectTrafficSide(segmentIds[0]);

        // ── Step 1: Determine which geometric side each segment is on ──────
        log(`${scriptName} Step 1: determining segment sides...`);
        const segmentSides = {};
        for (const segId of segmentIds) {
            const seg = getSeg(segId);
            if (!seg) continue;
            segmentSides[segId] = determineSideOfLine(seg.geometry.coordinates, guideCoords);
        }
        log(`${scriptName}   Sides: ${segmentIds.map(id => `${id}=${segmentSides[id]}`).join(', ')}`);

        // ── Step 2: Detect independent chains, assign opposite sides ──────
        // When there are exactly 2 independent chains (segments that don't share
        // nodes), force one to the left side and the other to the right side.
        // This creates a parallel pair offset outward from the guide line — each
        // chain spreads away from the center instead of both crowding one side.
        // this overrides the detected sides, so two chains that really
        // do sit on the same side get split apart. Ceiling: a heuristic cannot
        // read intent — upgrade path is a UI toggle for "keep detected sides".
        log(`${scriptName} Step 2: detecting independent chains...`);

        // Chain adjacency built from the node → segments map in one pass,
        // instead of the previous per-segment × per-node × per-segment scan.
        const segNeighbours = new Map(segmentIds.map(id => [id, new Set()]));
        for (const segsAtNode of nodeSegments.values()) {
            for (const a of segsAtNode) {
                for (const b of segsAtNode) {
                    if (a !== b) segNeighbours.get(a).add(b);
                }
            }
        }

        const visited = new Set();
        const chains = [];
        for (const segId of segmentIds) {
            if (visited.has(segId)) continue;
            const chain = [segId];
            visited.add(segId);
            const queue = [segId];
            while (queue.length > 0) {
                const cur = queue.shift();
                for (const n of segNeighbours.get(cur) ?? []) {
                    if (!visited.has(n)) { visited.add(n); queue.push(n); chain.push(n); }
                }
            }
            chains.push(chain);
        }
        log(`${scriptName}   Found ${chains.length} independent chain(s)`);
        for (let ci = 0; ci < chains.length; ci++) {
            log(`${scriptName}     Chain ${ci}: ${chains[ci].length} seg(s), sides: ${chains[ci].map(sid => segmentSides[sid]).join(', ')}`);
        }
        // If exactly 2 chains on the same side, spread outward by assigning
        // opposite sides. The chain FURTHER from the guide line (larger perp
        // distance) stays on its detected side; the CLOSER chain flips. This
        // ensures the physically outermost chain stays outward on its natural
        // side, matching the user's spatial expectation.
        if (chains.length === 2) {
            const c0Side = segmentSides[chains[0][0]];
            const c1Side = segmentSides[chains[1][0]];
            if (c0Side === c1Side) {
                // Compute average center and perpendicular distance for each chain
                const chainDist = [0, 0];
                for (let ci = 0; ci < 2; ci++) {
                    let sumLon = 0, sumLat = 0, count = 0;
                    for (const segId of chains[ci]) {
                        const seg = getSeg(segId);
                        if (!seg) continue;
                        for (const c of seg.geometry.coordinates) { sumLon += c[0]; sumLat += c[1]; count++; }
                    }
                    if (count === 0) continue;
                    const center = [sumLon / count, sumLat / count];
                    const nearest = turf.nearestPointOnLine(guideLine, turf.point(center));
                    chainDist[ci] = turf.distance(turf.point(center), turf.point(nearest.geometry.coordinates), { units: 'meters' });
                    log(`${scriptName}     Chain ${ci} center distance from guide: ${chainDist[ci].toFixed(2)}m`);
                }
                // Flip the closer chain; keep the further chain on its detected side
                const flipIdx = chainDist[0] < chainDist[1] ? 0 : 1;
                const keepIdx = 1 - flipIdx;
                const flipTo = c0Side === 'left' ? 'right' : 'left';
                log(`${scriptName}   Both chains on "${c0Side}" — keeping chain ${keepIdx} (${chainDist[keepIdx].toFixed(2)}m), flipping chain ${flipIdx} (${chainDist[flipIdx].toFixed(2)}m) to "${flipTo}"`);
                for (const segId of chains[flipIdx]) segmentSides[segId] = flipTo;
            }
        }

        // ── Step 3: Make each chain internally consistent ─────────────────
        // Within a chain, segments may detect on different sides, creating
        // cross-side shared nodes inside the chain. This triggers a global
        // majority vote that collapses BOTH chains to one side. Fix by
        // forcing each chain to its own majority side first.
        log(`${scriptName} Step 3: making chains internally consistent...`);
        for (let ci = 0; ci < chains.length; ci++) {
            let left = 0, right = 0;
            for (const segId of chains[ci]) {
                if (segmentSides[segId] === 'left') left++;
                else if (segmentSides[segId] === 'right') right++;
            }
            if (left > 0 && right > 0) {
                const majoritySide = left >= right ? 'left' : 'right';
                log(`${scriptName}     Chain ${ci}: mixed (L:${left}, R:${right}) → forcing to "${majoritySide}"`);
                for (const segId of chains[ci]) segmentSides[segId] = majoritySide;
            } else {
                log(`${scriptName}     Chain ${ci}: consistent (${left > 0 ? 'left' : 'right'})`);
            }
        }

        // ── Step 4: Detect cross-side shared nodes ─────────────────────────
        log(`${scriptName} Step 4: detecting cross-side shared nodes...`);
        const neutralNodeIds = new Set();
        for (const [nodeId, segsAtNode] of nodeSegments) {
            let hasLeft = false, hasRight = false;
            for (const segId of segsAtNode) {
                if (segmentSides[segId] === 'left') hasLeft = true;
                else if (segmentSides[segId] === 'right') hasRight = true;
            }
            if (hasLeft && hasRight) {
                neutralNodeIds.add(nodeId);
                log(`${scriptName}   node ${nodeId}: connected to BOTH left and right — will stay on guide line`);
            }
        }

        // ── Step 5: If cross-side nodes exist, force all to majority side ──
        // a single cross-side node moves ALL selected segments onto
        // one side via a global majority vote, which can defeat the drawn
        // intent. Ceiling: O(n) vote instead of per-node resolution — upgrade
        // path is resolving each cross-side node individually.
        if (neutralNodeIds.size > 0) {
            let left = 0, right = 0;
            for (const side of Object.values(segmentSides)) {
                if (side === 'left') left++;
                else if (side === 'right') right++;
            }
            const majoritySide = left >= right ? 'left' : 'right';
            log(`${scriptName}   Cross-side nodes found — forcing all ${segmentIds.length} segments to "${majoritySide}"`);
            for (const segId of segmentIds) {
                segmentSides[segId] = majoritySide;
            }
            neutralNodeIds.clear();
        }

        // ── Step 6: Compute node positions & segment geometries together ──
        // Strategy: create the offset guide line, slice portions for each segment,
        // then derive node positions from the slice endpoints. This ensures node
        // positions and segment endpoints are in sync. Cross-side shared nodes
        // are the exception (placed on the guide line in the next step).
        log(`${scriptName} Step 6: grouping segments by side and computing offset slices...`);

        const nodeNewPositions = new Map(); // nodeId → [lon, lat]
        const segmentNewGeometries = new Map(); // segId → [[lon,lat], ...]

        // Group segments by side with projection info
        const sideGroups = {}; // side → [{segId, fromNodeId, toNodeId, projStart, projEnd, startLoc, endLoc}]
        for (const segId of segmentIds) {
            const seg = getSeg(segId);
            if (!seg) continue;
            const side = segmentSides[segId];
            if (side !== 'left' && side !== 'right') continue;
            const firstCoord = seg.geometry.coordinates[0];
            const lastCoord = seg.geometry.coordinates[seg.geometry.coordinates.length - 1];
            const projStart = turf.nearestPointOnLine(guideLine, turf.point(firstCoord));
            const projEnd = turf.nearestPointOnLine(guideLine, turf.point(lastCoord));

            if (!sideGroups[side]) sideGroups[side] = [];
            sideGroups[side].push({
                segId,
                fromNodeId: seg.fromNodeId,
                toNodeId: seg.toNodeId,
                projStartCoord: projStart.geometry.coordinates,
                projEndCoord: projEnd.geometry.coordinates,
                // properties.location is KILOMETRES — only ratios are used below,
                // so the unit cancels out.
                startLoc: projStart.properties.location,
                endLoc: projEnd.properties.location
            });
        }

        // Process each side group independently
        for (const [side, segs] of Object.entries(sideGroups)) {
            log(`${scriptName}   Processing ${side} side: ${segs.length} segments`);

            // Sort by projection start location along the guide line
            segs.sort((a, b) => Math.min(a.startLoc, a.endLoc) - Math.min(b.startLoc, b.endLoc));

            // Find the true extremes (handling reversed projections)
            let trueMinCoord = null, trueMinLoc = Infinity;
            let trueMaxCoord = null, trueMaxLoc = -Infinity;
            for (const s of segs) {
                const sLoc = Math.min(s.startLoc, s.endLoc);
                const eLoc = Math.max(s.startLoc, s.endLoc);
                const sCoord = s.startLoc <= s.endLoc ? s.projStartCoord : s.projEndCoord;
                const eCoord = s.endLoc >= s.startLoc ? s.projEndCoord : s.projStartCoord;
                if (sLoc < trueMinLoc) { trueMinLoc = sLoc; trueMinCoord = sCoord; }
                if (eLoc > trueMaxLoc) { trueMaxLoc = eLoc; trueMaxCoord = eCoord; }
            }
            if (!trueMinCoord || !trueMaxCoord) continue;

            // Slice the guide line from min to max.
            // trueMinLoc ≤ trueMaxLoc always holds (the minimum of the per-segment
            // minima can never exceed the maximum of the per-segment maxima), so
            // one slice direction covers every case.
            let sliceCoords = turf.lineSlice(
                turf.point(trueMinCoord),
                turf.point(trueMaxCoord),
                guideLine
            ).geometry.coordinates;
            if (sliceCoords.length < 2) {
                sliceCoords = [trueMinCoord, trueMaxCoord];
            }

            // ── Place every node by ARC LENGTH along the guide ────────────────
            // Each node is found by walking the guide to its arc length and stepping
            // halfD along the LOCAL edge normal there, so it lands opposite the point
            // it was projected from. The previous approach mapped a guide fraction
            // onto a fraction of the offset line's own length, which assumed the
            // offset stretches the guide proportionally — it cannot, because each
            // guide leg shortens by a constant halfD·tan(theta/2) at a bend. On a
            // corner with uneven legs that slid nodes along the curve by up to 15.8m
            // (measured). Arc-length placement carries no such assumption.
            const sliceCum = cumulativeLengthsM(sliceCoords);
            const sliceTotalM = sliceCum[sliceCum.length - 1];
            const vertexGroups = offsetVertexCoords(sliceCoords, halfD, side);

            // properties.location is kilometres along the guide, so the segment's span
            // converts to metres from the slice start; clamp it into the slice.
            const toSliceMetres = (loc) =>
                Math.max(0, Math.min(sliceTotalM, (loc - trueMinLoc) * 1000));

            log(`${scriptName}     ${side} side: slice has ${sliceCoords.length} coords / ${sliceTotalM.toFixed(1)}m`);

            // Cut each segment's portion of the offset and record positions
            for (const s of segs) {
                const dStart = toSliceMetres(Math.min(s.startLoc, s.endLoc));
                const dEnd = toSliceMetres(Math.max(s.startLoc, s.endLoc));

                const segCoords = offsetSliceSegment(
                    sliceCoords, vertexGroups, sliceCum, dStart, dEnd, halfD, side
                );

                // Reverse if the segment's original orientation was reversed
                if (s.startLoc > s.endLoc) {
                    segCoords.reverse();
                }

                // Record the node position from the first endpoint seen.
                // Step 8 then snaps every segment endpoint onto these positions,
                // so ordering here cannot leave geometry and nodes disagreeing.
                if (!neutralNodeIds.has(s.fromNodeId) && !nodeNewPositions.has(s.fromNodeId)) {
                    nodeNewPositions.set(s.fromNodeId, segCoords[0]);
                }
                if (!neutralNodeIds.has(s.toNodeId) && !nodeNewPositions.has(s.toNodeId)) {
                    nodeNewPositions.set(s.toNodeId, segCoords[segCoords.length - 1]);
                }

                segmentNewGeometries.set(s.segId, segCoords);
                log(`${scriptName}     seg ${s.segId} (${side}): span=[${dStart.toFixed(1)}m,${dEnd.toFixed(1)}m], geometry has ${segCoords.length} coords`);
            }
        }

        // ── Step 7: Set cross-side shared node positions (on guide line) ──
        // A node touching both a left and a right segment sits on the guide line
        // itself; Step 8 then pulls both sides' endpoints onto it.
        // this: one position per node, so the side that claimed it first wins
        // and the other side's segment bends up to halfD at that junction. That is
        // deliberate (a bend beats a gap) but it does mean a shared node is not
        // truly "between" both offsets.
        log(`${scriptName} Step 7: setting ${neutralNodeIds.size} cross-side shared node(s) on guide line...`);
        const neutralList = [...neutralNodeIds];
        const neutralNodes = await Promise.all(
            neutralList.map((nodeId) => sdk.DataModel.Nodes.getById({ nodeId }))
        );
        for (let idx = 0; idx < neutralList.length; idx++) {
            const nodeId = neutralList[idx];
            const node = neutralNodes[idx];
            if (!node) continue;
            const nearest = turf.nearestPointOnLine(guideLine, turf.point(node.geometry.coordinates));
            nodeNewPositions.set(nodeId, nearest.geometry.coordinates);
            log(`${scriptName}   neutral node ${nodeId} → guide line [${nearest.geometry.coordinates[0].toFixed(6)},${nearest.geometry.coordinates[1].toFixed(6)}]`);
        }
        log(`${scriptName} Step 7: ${nodeNewPositions.size} unique node positions computed`);

        // ── Step 8: Reconcile segment endpoints with node positions ───────
        // WME treats node coordinates as authoritative: a segment whose stored
        // endpoint differs from its node is silently corrected or drawn with a
        // gap. Force every endpoint onto the position its node is about to be
        // moved to, so Step 10 writes geometry that already agrees. This covers
        // the cross-side nodes placed in Step 7 as well as ordinary shared nodes.
        let snappedEndpoints = 0;
        for (const [segId, coords] of segmentNewGeometries) {
            const seg = getSeg(segId);
            if (!seg || coords.length < 2) continue;
            const fromPos = nodeNewPositions.get(seg.fromNodeId);
            const toPos = nodeNewPositions.get(seg.toNodeId);
            if (fromPos && coords[0] !== fromPos) { coords[0] = fromPos; snappedEndpoints++; }
            if (toPos && coords[coords.length - 1] !== toPos) {
                coords[coords.length - 1] = toPos;
                snappedEndpoints++;
            }
        }
        log(`${scriptName} Step 8: reconciled ${snappedEndpoints} endpoint(s) with node positions`);

        // Guard: reconciliation can collapse a very short segment whose two ends
        // both landed on the same spot, and WME rejects zero-length geometry.
        // Detect it here — before any mutation — so the run aborts cleanly with
        // nothing to roll back.
        for (const [segId, coords] of segmentNewGeometries) {
            if (coords.length < 2) continue;
            const spanM = turf.distance(turf.point(coords[0]), turf.point(coords[coords.length - 1]), { units: 'meters' });
            if (spanM < MIN_SEGMENT_SPAN_M) {
                console.error(`${scriptName} aborting: seg ${segId} would collapse to ${spanM.toFixed(3)}m`);
                WazeToastr.Alerts.error(scriptName, language.strWouldCollapse);
                return false;
            }
        }

        // ── Step 9: Snapshot the turn state at every affected node ────────
        // Reshaping a node's geometry can drop or flip its turns. Record the full
        // allowed/forbidden state BEFORE mutating so Step 11 can re-apply it.
        // allowNodeTurns({allow:true}) was previously used here, but it also
        // un-forbids restrictions the editor set deliberately at those nodes.
        // The key includes the direction flags because one segment pair can have
        // separate forward/reverse turns at the same node.
        const turnKey = (t) => `${t.fromSegmentId}|${t.fromSegmentFwd}|${t.toSegmentId}|${t.toSegmentFwd}`;
        const turnStateBefore = new Map(); // nodeId → Map<turnKey, isAllowed>
        for (const nodeId of nodeNewPositions.keys()) {
            let turns;
            try {
                if (!(await sdk.DataModel.Turns.canEditTurnsThroughNode({ nodeId }))) continue;
                turns = await sdk.DataModel.Turns.getTurnsThroughNode({ nodeId });
            } catch (ex) {
                console.error(`${scriptName}   turn snapshot failed for node ${nodeId}:`, ex);
                continue;
            }
            turnStateBefore.set(nodeId, new Map(turns.map(t => [turnKey(t), t.isAllowed])));
        }

        // ── Step 10: Move all nodes, then update segment geometries ────────
        log(`${scriptName} Step 10: moving ${nodeNewPositions.size} unique nodes...`);
        for (const [nodeId, newPos] of nodeNewPositions) {
            log(`${scriptName}   moveNode id=${nodeId} → [${newPos[0].toFixed(6)},${newPos[1].toFixed(6)}]`);
            await sdk.DataModel.Nodes.moveNode({
                id: nodeId,
                geometry: { type: 'Point', coordinates: newPos }
            });
        }

        log(`${scriptName} Step 10: updating ${segmentNewGeometries.size} segment geometries (offset-sliced, follows guide line shape)...`);
        for (const [segId, coords] of segmentNewGeometries) {
            if (coords.length >= 2) {
                await sdk.DataModel.Segments.updateSegment({
                    segmentId: segId,
                    geometry: { type: 'LineString', coordinates: coords }
                });
            }
        }

        // ── Step 11: Re-apply the snapshotted turn state ──────────────────
        // Restores BOTH directions: a turn that was forbidden before the move
        // must stay forbidden, otherwise geometry re-evaluation silently
        // un-forbids restrictions the editor set on the same nodes.
        log(`${scriptName} Step 11: restoring turns at ${turnStateBefore.size} node(s)...`);
        for (const [nodeId, stateBefore] of turnStateBefore) {
            let turnsNow;
            try {
                turnsNow = await sdk.DataModel.Turns.getTurnsThroughNode({ nodeId });
            } catch (ex) {
                console.error(`${scriptName}   turn restore failed for node ${nodeId}:`, ex);
                continue;
            }

            let restored = 0, failed = 0;
            const nowKeys = new Set();
            for (const turn of turnsNow) {
                const key = turnKey(turn);
                nowKeys.add(key);
                // A turn with no prior state is one WME created during the move —
                // leave its default alone rather than guessing.
                if (!stateBefore.has(key)) continue;
                const want = stateBefore.get(key);
                if (turn.isAllowed === want) continue;
                try {
                    await sdk.DataModel.Turns.updateTurn({ turnId: turn.id, isAllowed: want });
                    restored++;
                } catch (ex) {
                    // Per-turn isolation: one rejected turn must not abandon the rest.
                    failed++;
                    console.error(`${scriptName}   could not set turn ${turn.id} (node ${nodeId}) to ${want}:`, ex);
                }
            }
            // A turn that existed before but is gone now was dropped by the move
            // and cannot be re-created from here.
            for (const key of stateBefore.keys()) {
                if (!nowKeys.has(key)) console.warn(`${scriptName}   turn ${key} at node ${nodeId} no longer exists after the move`);
            }
            if (restored > 0 || failed > 0) log(`${scriptName}   node ${nodeId}: restored ${restored}, failed ${failed}`);
        }

        log(`========== ${scriptName} applyMakeParallel END ==========`);

        // ── AFTER snapshot (debug only) ────────────────────────────────────
        if (DEBUG) {
            const afterSegs = await Promise.all(
                segmentIds.map((segId) => sdk.DataModel.Segments.getById({ segmentId: segId }))
            );
            for (let idx = 0; idx < segmentIds.length; idx++) {
                const seg = afterSegs[idx];
                log(`${scriptName}   seg ${segmentIds[idx]}: fromNode=${seg?.fromNodeId}, toNode=${seg?.toNodeId}, coords=${JSON.stringify(seg?.geometry.coordinates)}`);
            }
        }

        return true;
    }

    // ─── determineSideOfLine: which geometric side of a guide line a segment is on ──
    function determineSideOfLine(segmentCoords, guideCoords) {
        // Compute the midpoint of the segment geometry
        let sumLon = 0;
        let sumLat = 0;
        for (const coord of segmentCoords) {
            sumLon += coord[0];
            sumLat += coord[1];
        }
        const midLon = sumLon / segmentCoords.length;
        const midLat = sumLat / segmentCoords.length;

        // Build a turf line from the guide coords
        const guideLine = turf.lineString(guideCoords);
        const nearest = turf.nearestPointOnLine(guideLine, turf.point([midLon, midLat]));

        const nearestLon = nearest.geometry.coordinates[0];
        const nearestLat = nearest.geometry.coordinates[1];

        // The segment (index) of the guide line containing the nearest point
        const idx = nearest.properties.index;
        const p1 = guideCoords[idx];
        const p2 = guideCoords[Math.min(idx + 1, guideCoords.length - 1)];

        // Bearing of the guide line at the nearest point
        const bearing = turf.bearing(turf.point(p1), turf.point(p2));

        // Bearing from the nearest point to the segment midpoint
        const toSegment = turf.bearing(
            turf.point([nearestLon, nearestLat]),
            turf.point([midLon, midLat])
        );

        // Cross product (z-component) between guide direction and segment direction.
        // IMPORTANT: turf.bearing uses 0° = North, but Math.cos/sin use 0° = East.
        // Swap sin/cos to convert from bearing convention to vector components.
        const bearingRad = bearing * Math.PI / 180;
        const toSegmentRad = toSegment * Math.PI / 180;
        const dx = Math.sin(bearingRad);   // sin, not cos — bearing 0°=North → x=0
        const dy = Math.cos(bearingRad);   // cos, not sin — bearing 0°=North → y=1
        const sx = Math.sin(toSegmentRad);
        const sy = Math.cos(toSegmentRad);
        const cross = dx * sy - dy * sx;

        return cross > 0 ? 'left' : 'right';
    }

    // ─── dedupeCoords: drop consecutive repeated coordinates ────────────────
    // A repeated point creates a zero-length edge, which leaves the offset's angle
    // bisector undefined and makes turf.bearing() return 0 for that pair — both of
    // which silently corrupt the offset and the side detection. The draw tool can
    // emit the same position twice. (Idiom borrowed from WazePT Segments.)
    function dedupeCoords(coords) {
        const out = [];
        for (const coord of coords) {
            const prev = out[out.length - 1];
            if (!prev || prev[0] !== coord[0] || prev[1] !== coord[1]) out.push(coord);
        }
        return out;
    }

    // ─── unitVectorMetres: unit vector from coord a to coord b ─────────────
    // Only the direction is used, so an equirectangular scaling at the reference
    // latitude is exact for our purposes — and unlike turf.bearing it stays
    // well-defined however short the edge is.
    function unitVectorMetres(a, b) {
        const kx = Math.cos(a[1] * Math.PI / 180);
        const dx = (b[0] - a[0]) * kx;
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        return len > 0 ? { x: dx / len, y: dy / len } : { x: 0, y: 0 };
    }

    // ─── bearingFromXY: compass bearing of an (east, north) vector ─────────
    // Bearing 0° = north (y) and 90° = east (x), hence atan2(x, y).
    function bearingFromXY(x, y) {
        return (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
    }

    // ─── offsetAlongNormal: step `halfD` from a point along a side normal ──
    // (nx, ny) is the direction whose perpendicular is the offset direction, and
    // `scale` is the miter factor (1 for a plain normal).
    function offsetAlongNormal(coord, nx, ny, sideSign, halfD, scale = 1) {
        const offsetBearing = bearingFromXY(sideSign * ny, -sideSign * nx);
        return turf.destination(
            turf.point(coord),
            (halfD * scale) / 1000,
            offsetBearing,
            { units: 'kilometers' }
        ).geometry.coordinates;
    }

    // ─── offsetArcPoints: rounded join on the convex side of a bend ────────
    // A miter on the OUTSIDE of a corner ends up halfD/cos(theta/2) from the vertex
    // (measured: 24.75m where 17.5m was asked for, at a 90° corner on a 35m gap),
    // because the perpendicular feet fall beyond both edges. The exact parallel curve
    // there is an arc of radius halfD centred on the vertex, swept between the two
    // edge normals.
    function offsetArcPoints(vertex, incoming, outgoing, sideSign, halfD) {
        const b1 = bearingFromXY(sideSign * incoming.y, -sideSign * incoming.x);
        const b2 = bearingFromXY(sideSign * outgoing.y, -sideSign * outgoing.x);

        // Shortest sweep between the two normals, in (-180, 180].
        const delta = ((b2 - b1 + 540) % 360) - 180;
        const steps = Math.abs(delta) < 1e-9 ? 1 : OFFSET_ARC_STEPS;

        const points = [];
        for (let k = 0; k <= steps; k++) {
            const bearing = (b1 + delta * (k / steps) + 360) % 360;
            points.push(
                turf.destination(turf.point(vertex), halfD / 1000, bearing, { units: 'kilometers' })
                    .geometry.coordinates
            );
        }
        return points;
    }

    // ─── offsetVertexCoords: per-vertex offset for a guide polyline ─────────
    // Returns ONE ENTRY PER INPUT VERTEX. An entry is normally a single coordinate —
    // the miter point, exactly halfD from both adjacent edges — except on the convex
    // side of a bend, where it is the arc from offsetArcPoints(). Endpoints have a
    // single edge, where the bisector degenerates to that edge's normal.
    function offsetVertexCoords(guideCoords, halfD, side) {
        const out = [];
        const last = guideCoords.length - 1;
        const sideSign = side === 'left' ? -1 : 1;

        for (let i = 0; i <= last; i++) {
            if (i === 0 || i === last) {
                const u = i === 0
                    ? unitVectorMetres(guideCoords[0], guideCoords[1])
                    : unitVectorMetres(guideCoords[last - 1], guideCoords[last]);
                out.push([offsetAlongNormal(guideCoords[i], u.x, u.y, sideSign, halfD)]);
                continue;
            }

            const incoming = unitVectorMetres(guideCoords[i - 1], guideCoords[i]);
            const outgoing = unitVectorMetres(guideCoords[i], guideCoords[i + 1]);
            const bxRaw = incoming.x + outgoing.x;
            const byRaw = incoming.y + outgoing.y;
            const bisectorLen = Math.hypot(bxRaw, byRaw);

            if (bisectorLen < 1e-9) {
                // Exact reversal — no bisector exists. Follow the outgoing edge.
                out.push([offsetAlongNormal(guideCoords[i], outgoing.x, outgoing.y, sideSign, halfD)]);
                continue;
            }

            // cross > 0 means the path turns left at this vertex.
            const cross = incoming.x * outgoing.y - incoming.y * outgoing.x;
            // On the convex (outside) side of a bend a miter overshoots, so the true
            // parallel there is an arc instead.
            const convex = (cross > 0) !== (sideSign < 0);

            if (convex) {
                out.push(offsetArcPoints(guideCoords[i], incoming, outgoing, sideSign, halfD));
            } else {
                // |u + v| = 2·cos(theta/2) for deflection theta, so 2/|u + v| is exactly
                // the 1/cos(theta/2) miter factor. Done with vectors, so it is immune to
                // the 0°/360° wrap that averaging bearings would hit. Without the factor
                // the offset pinched by cos(theta/2) — measured 12.37m instead of 17.5m
                // at a 90° corner on a 35m gap.
                const miterFactor = Math.min(OFFSET_MITER_MAX, 2 / bisectorLen);
                out.push([
                    offsetAlongNormal(
                        guideCoords[i], bxRaw / bisectorLen, byRaw / bisectorLen, sideSign, halfD, miterFactor
                    )
                ]);
            }
        }

        return out;
    }

    // ─── canonicalOffsetVertex: the one position representing a vertex ─────
    // Used where a node lands exactly on a guide vertex, so both adjacent segments
    // agree on it. For a miter that is the miter point; for an arc it is the middle
    // point, i.e. the bisector direction at radius halfD.
    function canonicalOffsetVertex(group) {
        return group[Math.floor(group.length / 2)];
    }

    // ─── distanceMetres: local planar distance between two lon/lat coords ───
    // Equirectangular scaling at the mean latitude — far more accurate than the
    // lengths a drawn guide line has.
    function distanceMetres(a, b) {
        const kx = Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
        const dx = (b[0] - a[0]) * kx;
        const dy = b[1] - a[1];
        return Math.hypot(dx, dy) * (Math.PI / 180) * 6371008.8;
    }

    // ─── cumulativeLengthsM: running length of a lon/lat polyline in metres ──
    function cumulativeLengthsM(coords) {
        const cum = [0];
        for (let i = 0; i + 1 < coords.length; i++) {
            cum.push(cum[i] + distanceMetres(coords[i], coords[i + 1]));
        }
        return cum;
    }

    // ─── offsetPositionAt: the point `dist` metres along the guide, offset halfD ──
    // Strictly inside an edge the offset uses THAT edge's normal, which keeps the
    // point directly opposite the guide position it came from — no along-track drift.
    // On a vertex the vertex's canonical offset is used instead, so a corner is not
    // pinched and both neighbouring segments pick the same point.
    function offsetPositionAt(sliceCoords, vertexGroups, cum, dist, halfD, side) {
        const last = sliceCoords.length - 1;
        let k = 0;
        while (k < last - 1 && cum[k + 1] < dist) k++;

        const edgeLen = cum[k + 1] - cum[k];
        const t = edgeLen > 0 ? (dist - cum[k]) / edgeLen : 0;

        if (t <= VERTEX_EPS) return canonicalOffsetVertex(vertexGroups[k]);
        if (t >= 1 - VERTEX_EPS) return canonicalOffsetVertex(vertexGroups[k + 1]);

        const a = sliceCoords[k];
        const b = sliceCoords[k + 1];
        const u = unitVectorMetres(a, b);
        const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        return offsetAlongNormal(point, u.x, u.y, side === 'left' ? -1 : 1, halfD);
    }

    // ─── offsetSliceSegment: the offset geometry for one segment's span ────
    // Walks from dStart to dEnd: the two interpolated endpoints plus every guide
    // vertex strictly between them (contributing its miter or arc points).
    function offsetSliceSegment(sliceCoords, vertexGroups, cum, dStart, dEnd, halfD, side) {
        const out = [offsetPositionAt(sliceCoords, vertexGroups, cum, dStart, halfD, side)];
        for (let j = 1; j < sliceCoords.length - 1; j++) {
            if (cum[j] > dStart + VERTEX_EPS_M && cum[j] < dEnd - VERTEX_EPS_M) {
                out.push(...vertexGroups[j]);
            }
        }
        out.push(offsetPositionAt(sliceCoords, vertexGroups, cum, dEnd, halfD, side));

        // A span shorter than the vertex tolerance can land both endpoints on the same
        // vertex. WME rejects single-point geometry, and Step 8's collapse guard needs
        // two points to measure, so close it with a near-zero stub; the guard then
        // aborts the run cleanly instead of writing bad geometry.
        if (out.length < 2) out.push([out[0][0] + 1e-9, out[0][1] + 1e-9]);
        return out;
    }

    // ─── junctionAtEnd / junctionIndex: where a split's junction node goes ────
    // The junction with the PREVIOUS segment sits at the END of the produced geometry
    // for AB/AA and at the START for BA/BB. This rule used to be duplicated — once as
    // the endpoint adjustment in createSegments() and once as the endpoint read in
    // executeSplitMutations() — and the two copies have to agree or the point handed to
    // AddNode is not the coordinate the geometry was written with. It lives here once.
    const junctionAtEnd = (connMode) => connMode === 'AB' || connMode === 'AA';

    // Index of that endpoint inside a carriageway's coordinates. The two carriageways
    // are produced in OPPOSITE directions, so the junction is at the end of the LEFT
    // geometry and the start of the RIGHT one (mirrored for BA/BB).
    function junctionIndex(coords, connMode, isLeft) {
        const atEnd = junctionAtEnd(connMode);
        return (isLeft ? atEnd : !atEnd) ? coords.length - 1 : 0;
    }

    // ─── parallelJunctionPoint: where two carriageways' offset lines cross ────
    // At an INTERIOR junction of a multi-segment split the node has to sit where the two
    // carriageways actually meet while BOTH stay parallel to their own segment — the
    // intersection of the two offset lines. Placing it on the previous carriageway's own
    // endpoint (the earlier behaviour) puts it on only ONE of the two offset lines, so the
    // following carriageway gets dragged off its line: it kinks at the junction, stops
    // being parallel, and at a bend the node slides away from the perpendicular of the
    // shared junction node.
    //
    // prevSide  – the previous carriageway's junction-side endpoint (it lies on its line)
    // prevInner – the adjacent vertex of that carriageway, fixing its direction
    // currOrigEdge – [junctionEnd, innerVertex] of the CURRENT segment's ORIGINAL geometry
    // node      – the shared junction node's coordinate
    // halfD     – the carriageway offset
    // Returns the junction coordinate, or null when the two lines are collinear (a
    // straight-through junction), where the previous endpoint already IS the junction.
    function parallelJunctionPoint(prevSide, prevInner, currOrigEdge, node, halfD) {
        if (!prevSide || !prevInner || !currOrigEdge || !node) return null;
        const [currAtNode, currAway] = currOrigEdge;

        // Local metric frame centred on the shared node: lon/lat degrees are not
        // isotropic, so every direction and intersection below is computed in metres.
        const MPERDEG = Math.PI / 180 * 6371008.8;
        const kx = Math.cos(node[1] * Math.PI / 180);
        const toXY = (c) => ({ x: (c[0] - node[0]) * kx * MPERDEG, y: (c[1] - node[1]) * MPERDEG });
        const toLonLat = (p) => [node[0] + p.x / (kx * MPERDEG), node[1] + p.y / MPERDEG];

        const A = toXY(prevSide);
        const dIn = unitVectorMetres(prevInner, prevSide);   // chain direction INTO the junction
        const dOut = unitVectorMetres(currAtNode, currAway); // chain direction OUT of the junction
        const e = unitVectorMetres(node, prevSide);          // which side the previous carriageway is on

        // The current carriageway is the current segment's own offset, on the SAME side of
        // the chain as the previous carriageway. "Same side" is measured against the CHAIN
        // direction — not against the segment's own A→B sense, which can point either way
        // depending on how the segment happens to be stored — and that is what keeps this
        // free of the from/to convention.
        const sPrev = Math.sign(dIn.x * e.y - dIn.y * e.x) || 1;
        const left = { x: -dOut.y, y: dOut.x };
        const B = { x: sPrev * left.x * halfD, y: sPrev * left.y * halfD }; // offset point, relative to the node

        const denom = dIn.x * dOut.y - dIn.y * dOut.x;
        // Straight-through junction: the two offset lines are parallel, so their
        // intersection cannot be evaluated — only approached as a limit, and that limit is
        // the PERPENDICULAR FOOT of the shared node, which is exactly where prevSide already
        // sits. This case used to return null and fall back to the cached coordinate, and
        // THAT is the path a straight junction takes: the cache is a different carriageway's
        // earlier endpoint rather than a point derived from this node, and unlike every bent
        // junction it also skipped pullCarriagewayEnd, so the previous carriageway kept its
        // own endpoint and the node never ended up on the shared point's perpendicular.
        if (Math.abs(denom) < 1e-9) {
            const footDist = Math.hypot(A.x, A.y);
            // Self-check: prevSide must BE that foot, i.e. halfD from the node. If the end
            // nearest the node is not the node's own offset point, this shortcut would be
            // wrong too — decline instead of placing a node on trust.
            if (Math.abs(footDist - halfD) > ADD_NODE_TOLERANCE_M) {
                console.warn(`${scriptName} parallelJunctionPoint: the previous carriageway's junction end is ` +
                    `${footDist.toFixed(3)}m from the shared node (expected ${halfD.toFixed(3)}m) — not using the collinear shortcut`);
                return null;
            }
            return toLonLat(A);
        }

        // Intersect prev's offset line (through A, direction dIn) with curr's (through B,
        // direction dOut): A + t·dIn = B + u·dOut.
        let t = ((B.x - A.x) * dOut.y - (B.y - A.y) * dOut.x) / denom;

        // Bound the miter so a very sharp bend cannot throw the node far from the junction.
        // The clamp slides along PREV's line, so that carriageway still ends exactly where
        // its own offset line runs; beyond ~120° of bend no single point is on both lines,
        // and this keeps the compromise on the side that has already been written.
        const maxM = halfD * OFFSET_MITER_MAX;
        const aDotD = A.x * dIn.x + A.y * dIn.y;
        const tMax = -aDotD + Math.sqrt(Math.max(0, aDotD * aDotD - (A.x * A.x + A.y * A.y - maxM * maxM)));
        // A sharp bend puts the intersection BEHIND the node (t negative), so the bound is
        // on |t|, not t. Getting this wrong let a 150° junction place the node twice as far
        // out as the cap allows.
        if (Math.abs(t) > tMax) t = Math.sign(t) * tMax;

        const M = { x: A.x + dIn.x * t, y: A.y + dIn.y * t };
        return toLonLat(M);
    }

    // ─── junctionEndOfOriginal: which end of the current segment meets the previous ones ──
    // Compared by COORDINATE, not by node id. A freshly split, unsaved segment does not
    // report usable from/to node ids — observed on a real run, where intersecting the
    // carriageways' node-id sets with the current segment's came back EMPTY and the whole
    // junction snap silently fell back — but its original geometry's two endpoints ARE the
    // two nodes. Returns the end and inner indices into currCoords, or null when the two
    // ends are comparably close (a short segment between junctions) and guessing an end
    // would be worse than falling back to the cached coordinate.
    function junctionEndOfOriginal(currCoords, prevEnds) {
        if (!currCoords || currCoords.length < 2 || !prevEnds || prevEnds.length === 0) return null;
        const last = currCoords.length - 1;
        const nearestPrev = (c) => Math.min(...prevEnds.map((p) => distanceMetres(c, p)));
        const dStart = nearestPrev(currCoords[0]);
        const dEnd = nearestPrev(currCoords[last]);

        const nearD = Math.min(dStart, dEnd);
        const farD = Math.max(dStart, dEnd);
        if (farD < Math.max(2 * nearD, 1)) return null;

        return dStart <= dEnd ? { end: 0, inner: 1 } : { end: last, inner: last - 1 };
    }

    // ─── parallelJunctionSnap: the junction point for one interior junction ──
    // Gathers what parallelJunctionPoint() needs for the left and the right carriageway.
    // The shared node is located geometrically, from the current segment's ORIGINAL
    // endpoints, because the previous carriageways are freshly split and unsaved and so
    // cannot be relied on to report node ids (see junctionEndOfOriginal).
    async function parallelJunctionSnap(prevLeftId, prevRightId, currSeg, halfD) {
        const [prevLeftSdk, prevRightSdk] = await Promise.all([
            sdk.DataModel.Segments.getById({ segmentId: prevLeftId }),
            sdk.DataModel.Segments.getById({ segmentId: prevRightId })
        ]);
        if (!prevLeftSdk || !prevRightSdk || !currSeg) return null;

        const prevEnds = [];
        for (const seg of [prevLeftSdk, prevRightSdk]) {
            const coords = seg.geometry?.coordinates;
            if (coords && coords.length >= 2) prevEnds.push(coords[0], coords[coords.length - 1]);
        }
        if (prevEnds.length === 0) {
            log(`${scriptName} parallelJunctionSnap: no usable previous carriageway geometry`);
            return null;
        }

        const origCoords = currSeg.geometry.coordinates;
        const ends = junctionEndOfOriginal(origCoords, prevEnds);
        if (!ends) {
            log(`${scriptName} parallelJunctionSnap: could not tell which end of seg ${currSeg.id} meets the previous carriageways — using the cached coordinate`);
            return null;
        }

        // The shared junction node IS this original endpoint. createSegments is about to
        // overwrite the geometry, so the edge is captured now: after the split the junction
        // vertex already carries the previous carriageway's coordinate and the edge through
        // it lies on neither offset line.
        const nodeCoord = origCoords[ends.end];
        const currEdge = [origCoords[ends.end], origCoords[ends.inner]];

        const pointFor = (prevSeg) => {
            const coords = prevSeg.geometry.coordinates;
            const idx = nearestEndIndex(coords, nodeCoord).index;
            const inner = idx === 0 ? 1 : idx - 1;
            if (inner < 0 || inner >= coords.length) return null;
            return parallelJunctionPoint(coords[idx], coords[inner], currEdge, nodeCoord, halfD);
        };

        const snap = { left: pointFor(prevLeftSdk), right: pointFor(prevRightSdk), node: nodeCoord };
        log(`${scriptName} parallelJunctionSnap: seg ${currSeg.id} junction at its ` +
            `${ends.end === 0 ? 'start' : 'end'} [${nodeCoord[0].toFixed(6)},${nodeCoord[1].toFixed(6)}] —`,
            'left=', snap.left ? JSON.stringify(snap.left) : 'collinear (cached end used)',
            'right=', snap.right ? JSON.stringify(snap.right) : 'collinear (cached end used)');
        return snap;
    }

    // ─── nearestEndIndex: closest end of a geometry to a coordinate ──────────
    // Used by the AddNode check below, which must not assume anything about which end
    // a segment was written with — it measures instead.
    function nearestEndIndex(coords, coordinate) {
        const first = distanceMetres(coordinate, coords[0]);
        const last = distanceMetres(coordinate, coords[coords.length - 1]);
        return first <= last ? { index: 0, distance: first } : { index: coords.length - 1, distance: last };
    }

    // ─── logAddNodeCheck: measures the AddNode placement error ───────────────
    // The node is created from ONE point, read back out of the current segment's
    // geometry. Placement is only correct if that point also sits on the facing end of
    // the segment being joined to it; otherwise WME pulls that segment across to meet
    // the node and the junction silently moves. Both distances are reported against
    // whichever end is nearest, so no end convention is assumed here.
    // ─── junctionDeflectionDeg: how sharply a carriageway turns at its junction end ──
    // The angle between the edge that ends at the junction and the next edge inward.
    // 0° = the carriageway runs straight through, which is what a correct junction looks
    // like on a straight road. This is the measurement that shows a KINKED junction: a
    // point-coincidence check cannot, because a carriageway whose end has been written onto
    // the other carriageway's endpoint IS an endpoint of both segments (distance 0.000m)
    // while being visibly bent there. A junction between two different original segments
    // legitimately shows the road's own bend, so read the value against how straight the
    // road is at that node.
    function junctionDeflectionDeg(coords, nodeCoord) {
        const idx = nearestEndIndex(coords, nodeCoord).index;
        const step = idx === 0 ? 1 : -1;
        const a = coords[idx];
        const b = coords[idx + step];
        const c = coords[idx + 2 * step];
        if (!b || !c) return null;

        const u1 = unitVectorMetres(a, b);  // leaving the junction
        const u2 = unitVectorMetres(b, c);  // the next edge inward
        if ((u1.x === 0 && u1.y === 0) || (u2.x === 0 && u2.y === 0)) return null;

        const dot = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
        return Math.acos(dot) * 180 / Math.PI;
    }

    function logAddNodeCheck(label, point, prevSeg, currSeg) {
        const prevCoords = prevSeg?.geometry?.coordinates;
        const currCoords = currSeg?.geometry?.coordinates;
        if (!point || !prevCoords?.length || !currCoords?.length) return;

        const prev = nearestEndIndex(prevCoords, point.coordinates);
        const curr = nearestEndIndex(currCoords, point.coordinates);
        // The deflection is reported alongside the distances because the distance ALONE
        // cannot tell a good junction from a snapped one: writing the new carriageway's end
        // onto the previous carriageway's endpoint makes the point an endpoint of both
        // segments, so it reads 0.000m while the carriageway is kinked there.
        const prevTurn = junctionDeflectionDeg(prevCoords, point.coordinates);
        const currTurn = junctionDeflectionDeg(currCoords, point.coordinates);
        const asDeg = (t) => (t === null ? 'n/a' : `${t.toFixed(1)}°`);

        const detail = `${scriptName}   AddNode ${label}: point=[${point.coordinates[0].toFixed(6)},${point.coordinates[1].toFixed(6)}]` +
            `  to prev end #${prev.index} = ${prev.distance.toFixed(3)}m` +
            `  to curr end #${curr.index} = ${curr.distance.toFixed(3)}m` +
            `  deflection prev=${asDeg(prevTurn)} curr=${asDeg(currTurn)}`;

        if (Math.max(prev.distance, curr.distance) > ADD_NODE_TOLERANCE_M) {
            console.warn(`${detail}  ← MISMATCH (tolerance ${ADD_NODE_TOLERANCE_M}m; WME will move a segment to meet this node)`);
        } else {
            log(`${detail}  ok`);
        }
    }

    // ─── logJunctionOffset: is the node where the shared point says it should be? ──
    // Decomposes the node's displacement from the SHARED junction node into "along the road"
    // and "perpendicular". A straight junction (both carriageways' edges at the node nearly
    // parallel) must be almost purely perpendicular; an along-road component there means the
    // node did not land on the shared point's perpendicular and a carriageway has to kink to
    // reach it. A bend legitimately has both, since its node sits on the bisector.
    function logJunctionOffset(label, point, nodeCoord, prevSeg, currSeg, halfD) {
        if (!point || !nodeCoord) return;
        const prevCoords = prevSeg?.geometry?.coordinates;
        const currCoords = currSeg?.geometry?.coordinates;
        if (!prevCoords?.length || !currCoords?.length) return;

        const edgeDir = (coords) => {
            const idx = nearestEndIndex(coords, nodeCoord).index;
            const inner = idx === 0 ? 1 : idx - 1;
            if (inner < 0 || inner >= coords.length) return null;
            return unitVectorMetres(coords[inner], coords[idx]);
        };
        const u = edgeDir(prevCoords);
        const v = edgeDir(currCoords);
        if (!u || !v) return;

        // Local metric frame centred on the shared node.
        const MPERDEG = Math.PI / 180 * 6371008.8;
        const kx = Math.cos(nodeCoord[1] * Math.PI / 180);
        const vec = {
            x: (point.coordinates[0] - nodeCoord[0]) * kx * MPERDEG,
            y: (point.coordinates[1] - nodeCoord[1]) * MPERDEG
        };
        const perp = Math.abs(vec.x * u.y - vec.y * u.x);
        const along = Math.abs(vec.x * u.x + vec.y * u.y);
        const angleDeg = Math.acos(Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y))) * 180 / Math.PI;

        const detail = `${scriptName}   junction ${label}: node is ${perp.toFixed(3)}m perpendicular / ` +
            `${along.toFixed(3)}m along the road from the shared point` +
            `  (junction angle ${angleDeg.toFixed(2)}°, want perp ${halfD.toFixed(2)}m)`;

        if (angleDeg < 1 && along > 0.5) {
            console.warn(`${detail}  ← MISMATCH: this junction is straight, so the along-road part should be ~0`);
        } else {
            log(`${detail}`);
        }
    }

    // ─── verifyConnectedNodes: confirm each connectSegments call joined its pair ──
    // Segments.connectSegments (WME SDK v2.382+) returns the connecting nodeId directly.
    // Verify via Nodes.getById() that both intended segments are in connectedSegmentIds
    // and that the node geometry matches the intended coordinate within tolerance.
    async function verifyConnectedNodes(connections) {
        for (const conn of connections) {
            const nodeId = conn.nodeId;
            if (nodeId == null) {
                console.warn(`${scriptName} connectSegments check (${conn.side}): returned no node id`);
                continue;
            }

            let sdkNode = null;
            try {
                sdkNode = await sdk.DataModel.Nodes.getById({ nodeId });
            } catch (ex) {
                console.warn(`${scriptName} connectSegments check: node ${nodeId} lookup threw:`, ex);
                continue;
            }
            if (!sdkNode) {
                console.warn(`${scriptName} connectSegments check: node ${nodeId} is missing from the SDK model`);
                continue;
            }

            const connected = Array.isArray(sdkNode.connectedSegmentIds) ? sdkNode.connectedSegmentIds : [];
            const intended = conn.segmentIds ?? [];
            const missing = intended.filter((segId) => !connected.includes(segId));
            const intendedCoords = conn.point?.coordinates ?? null;
            const drift = intendedCoords
                ? distanceMetres(intendedCoords, sdkNode.geometry.coordinates)
                : null;

            // NOTE: Nodes.isVirtual() is reported only for context. In WME a node joining
            // exactly two segments IS still "virtual" (a geometry node), so a true value
            // here is expected and is not a failure.
            let isVirtual = null;
            try {
                isVirtual = await sdk.DataModel.Nodes.isVirtual({ nodeId });
            } catch (ex) { /* reported as null */ }

            const detail = `${scriptName} connectSegments check (${conn.side}): node ${nodeId} connected=[${connected.join(', ')}]` +
                ` (wanted both of [${intended.join(', ')}])` +
                (drift === null ? '' : `  drift=${drift.toFixed(3)}m`) +
                (isVirtual === null ? '' : `  isVirtual=${isVirtual}`);

            if (connected.length < 2 || missing.length > 0) {
                console.warn(`${detail}  ← MISMATCH: the node did not attach to both segments`);
            } else if (drift !== null && drift > ADD_NODE_TOLERANCE_M) {
                console.warn(`${detail}  ← MISMATCH: node placed off the intended point`);
            } else {
                log(`${detail}  nodeCoord=${JSON.stringify(sdkNode.geometry.coordinates)}  ok`);
            }

            // Descartes error 705 invariant: every segment connected to this node must
            // have its attached edge coordinate match the node's coordinate exactly.
            const nodeCoords = sdkNode.geometry.coordinates;
            for (const segId of intended) {
                const seg = await sdk.DataModel.Segments.getById({ segmentId: segId });
                if (!seg?.geometry?.coordinates?.length) {
                    console.warn(`${scriptName} connectSegments 705-check (${conn.side}): seg ${segId} missing geometry`);
                    continue;
                }
                const c = seg.geometry.coordinates;
                const isFrom = seg.fromNodeId === nodeId;
                const isTo = seg.toNodeId === nodeId;
                const edgeIdx = isFrom ? 0 : (isTo ? c.length - 1 : -1);
                if (edgeIdx === -1) {
                    console.warn(
                        `${scriptName} connectSegments 705-check (${conn.side}): seg ${segId} ` +
                        `fromNode=${seg.fromNodeId} toNode=${seg.toNodeId} does NOT reference node ${nodeId}`
                    );
                    continue;
                }
                const edgeCoord = c[edgeIdx];
                const exact = edgeCoord[0] === nodeCoords[0] && edgeCoord[1] === nodeCoords[1];
                const diffMm = distanceMetres(edgeCoord, nodeCoords) * 1000;
                const msg =
                    `${scriptName} connectSegments 705-check (${conn.side}): seg ${segId} ` +
                    `${isFrom ? 'from' : 'to'}Node=${nodeId} edge#${edgeIdx}=${JSON.stringify(edgeCoord)} ` +
                    `vs node=${JSON.stringify(nodeCoords)} (diff=${diffMm.toFixed(4)}mm, exact=${exact})`;
                if (!exact) console.warn(`${msg}  ← CODE 705 MISMATCH!`);
                else log(`${msg}  ok`);
            }
        }
    }

    // ─── createSegments: split one segment and compute offset geometries ──────
    // 
    // NOTE: OpenLayers geometry operations (rotate, resize, clone on OL.Geometry.Point)
    // are replaced here with turf.js equivalents.
    // turf works in WGS84 (lon/lat). WME SDK segment.geometry is a GeoJSON LineString
    // already in WGS84.
    //
    async function createSegments(sel, displacement, connMode, junctionSnap = null) {
        log(`${scriptName} createSegments: segId=`, sel.id, 'displacement=', displacement, 'connMode=', connMode, 'junctionSnap=', junctionSnap);
        // SDK: segment.geometry is already a GeoJSON LineString { type:'LineString', coordinates:[[lon,lat],...] }
        const geomCoords = sel.geometry.coordinates;

        // Simplify geometry: for performance, keep only significant vertices.
        // turf.simplify works in WGS84 (lon/lat degrees).
        const lineFeature = turf.lineString(geomCoords);
        // tolerance in degrees ≈ 0.000001 is ~0.1m; 0.00001 is ~1m — use small value to preserve shape
        const simplified = turf.simplify(lineFeature, { tolerance: 0.000001, highQuality: true });
        const streetCoords = simplified.geometry.coordinates; // [[lon,lat], ...]

        let leftPoints = null;
        let rightPoints = null;
        let prevLeftEq = null;
        let prevRightEq = null;
        let leftPa, rightPa, leftPb, rightPb;

        // displacement is in meters; convert to displacement/2 for each side
        const halfD = displacement / 2;

        for (let i = 0; i < streetCoords.length - 1; i++) {
            const pa = streetCoords[i];   // [lon, lat]
            const pb = streetCoords[i + 1]; // [lon, lat]

            // Bearing from pa to pb
            const bearing = turf.bearing(turf.point(pa), turf.point(pb));

            // LHT (driving on left): left carriageway = bearing-90, right = bearing+90.
            // RHT (driving on right): sides are physically swapped — invert the offsets.
            const bearingLeft  = isLeftHandTraffic ? (bearing - 90 + 360) % 360 : (bearing + 90) % 360;
            const bearingRight = isLeftHandTraffic ? (bearing + 90) % 360 : (bearing - 90 + 360) % 360;

            // Half the gap in kilometres — the unit turf.destination expects.
            const halfDKm = halfD / 1000;

            // Compute offset points at distance halfD from each vertex, perpendicular to bearing
            // "Extend" pa backward along bearing by halfD to get offset origin, then rotate
            const leftPaPoint  = turf.destination(turf.point(pa), halfDKm, bearingLeft,  { units: 'kilometers' });
            const rightPaPoint = turf.destination(turf.point(pa), halfDKm, bearingRight, { units: 'kilometers' });
            const leftPbPoint  = turf.destination(turf.point(pb), halfDKm, bearingLeft,  { units: 'kilometers' });
            const rightPbPoint = turf.destination(turf.point(pb), halfDKm, bearingRight, { units: 'kilometers' });

            leftPa  = leftPaPoint.geometry.coordinates;
            rightPa = rightPaPoint.geometry.coordinates;
            leftPb  = leftPbPoint.geometry.coordinates;
            rightPb = rightPbPoint.geometry.coordinates;

            // Line equations for intersection calculation (in geographic coords)
            const leftEq  = getEquation({ x1: leftPa[0],  y1: leftPa[1],  x2: leftPb[0],  y2: leftPb[1] });
            const rightEq = getEquation({ x1: rightPa[0], y1: rightPa[1], x2: rightPb[0], y2: rightPb[1] });

            if (leftPoints === null && rightPoints === null) {
                leftPoints  = [leftPa];
                rightPoints = [rightPa];
            } else {
                const li = intersectX(leftEq, prevLeftEq);
                const ri = intersectX(rightEq, prevRightEq);

                if (li && ri) {
                    leftPoints.unshift(li);
                    rightPoints.push(ri);
                    if (i === 0) {
                        leftPoints  = [li];
                        rightPoints = [ri];
                    }
                } else {
                    leftPoints.unshift([...leftPb]);
                    rightPoints.push([...rightPb]);
                    if (i === 0) {
                        leftPoints  = [[...leftPb]];
                        rightPoints = [[...rightPb]];
                    }
                }
            }

            prevLeftEq  = leftEq;
            prevRightEq = rightEq;
        }

        // Append final point
        leftPoints.push([...leftPb]);
        rightPoints.push([...rightPb]);

        // Rotate left array so first→last ordering is consistent
        leftPoints.unshift(leftPoints[leftPoints.length - 1]);
        leftPoints.pop();

        // Split the original segment at midpoint using SDK
        log(`${scriptName} createSegments: calling SplitSegment, leftPoints=`, leftPoints.length, 'rightPoints=', rightPoints.length);
        const splitIds = await SplitSegment(sel);
        if (!splitIds) return null;

        // Reverse both so they flow A→B
        leftPoints  = leftPoints.reverse();
        rightPoints = rightPoints.reverse();

        // For AA/BB connection modes, swap left/right
        if (connMode === "AA" || connMode === "BB") {
            const aux  = leftPoints;
            leftPoints  = rightPoints;
            rightPoints = aux;
        }

        // Adjust endpoints to match previous iteration's cached connector coords.
        // junctionIndex() is the same rule executeSplitMutations() reads back with, so
        // the connectSegments point is exactly the coordinate written here.
        //
        // junctionSnap (interior multi-segment junctions) wins when present: it is the
        // intersection of the two offset lines, the only point that keeps BOTH carriageways
        // parallel. It is null for a straight-through junction where the foot check declined,
        // in which case the cached connector coordinate is used.
        const cacheReady = last_coord_left_first !== null && last_coord_left_last !== null &&
            last_coord_right_first !== null && last_coord_right_last !== null;
        if (junctionSnap?.left || junctionSnap?.right || cacheReady) {
            const atEnd = junctionAtEnd(connMode);
            const snapLeft  = junctionSnap?.left  ?? (cacheReady ? (atEnd ? last_coord_left_first  : last_coord_left_last)  : null);
            const snapRight = junctionSnap?.right ?? (cacheReady ? (atEnd ? last_coord_right_last  : last_coord_right_first) : null);

            if (snapLeft)  leftPoints[junctionIndex(leftPoints, connMode, true)]    = snapLeft;
            if (snapRight) rightPoints[junctionIndex(rightPoints, connMode, false)] = snapRight;
        }

        // Cache connector coords for next iteration
        last_coord_left_first  = leftPoints[0];
        last_coord_left_last   = leftPoints[leftPoints.length - 1];
        last_coord_right_first = rightPoints[0];
        last_coord_right_last  = rightPoints[rightPoints.length - 1];

        // Build GeoJSON LineString geometries for SDK updateSegment
        const newGeomLeft  = { type: 'LineString', coordinates: leftPoints };
        const newGeomRight = { type: 'LineString', coordinates: rightPoints };

        const leftSegId  = splitIds[0];
        const rightSegId = splitIds[1];

        log(`${scriptName} createSegments: updateSegment geometry left=`, leftSegId, 'right=', rightSegId);
        // SDK: updateSegment with new geometry — sequential awaits preserve ActionManager order
        await sdk.DataModel.Segments.updateSegment({ segmentId: leftSegId,  geometry: newGeomLeft });
        await sdk.DataModel.Segments.updateSegment({ segmentId: rightSegId, geometry: newGeomRight });

        // Set direction: one-way A→B for both segments
        // SDK SegmentDirection values: 'A_TO_B' | 'B_TO_A' | 'TWO_WAY'
        const [leftSeg, rightSeg] = await Promise.all([
            sdk.DataModel.Segments.getById({ segmentId: leftSegId }),
            sdk.DataModel.Segments.getById({ segmentId: rightSegId })
        ]);

        if (connMode === "AA" || connMode === "BB") {
            // Swap speed limits when direction is flipped
            if (leftSeg) {
                await sdk.DataModel.Segments.updateSegment({
                    segmentId: leftSegId,
                    direction: 'A_TO_B',
                    fwdSpeedLimit: leftSeg.revSpeedLimit,
                    revSpeedLimit: leftSeg.fwdSpeedLimit
                });
            }
            if (rightSeg) {
                await sdk.DataModel.Segments.updateSegment({
                    segmentId: rightSegId,
                    direction: 'A_TO_B',
                    fwdSpeedLimit: rightSeg.revSpeedLimit,
                    revSpeedLimit: rightSeg.fwdSpeedLimit
                });
            }
        } else {
            await sdk.DataModel.Segments.updateSegment({ segmentId: leftSegId,  direction: 'A_TO_B' });
            await sdk.DataModel.Segments.updateSegment({ segmentId: rightSegId, direction: 'A_TO_B' });
        }

        log(`${scriptName} createSegments done — returning`, splitIds);
        return splitIds;
    }
    // Replaces legacy Waze/Action/SplitSegments require() pattern.
    // SDK: DataModel.Segments.splitSegment({ segmentId, splitPoint: GeoJSON Point })
    //
    async function SplitSegment(seg) {
        log(`${scriptName} SplitSegment: segId=`, seg.id, 'coords=', seg.geometry.coordinates.length);
        if (!(await sdk.DataModel.Segments.hasPermissions({ segmentId: seg.id }))) {
            log(`${scriptName} SplitSegment: no permissions for segment`, seg.id);
            return undefined;
        }

        const coords = seg.geometry.coordinates;
        if (!coords || coords.length < 2) return undefined;

        // Ensure at least 3 points (insert midpoint if only 2 vertices)
        let workCoords = [...coords];
        if (workCoords.length === 2) {
            const mid = [
                (workCoords[0][0] + workCoords[1][0]) / 2,
                (workCoords[0][1] + workCoords[1][1]) / 2
            ];
            workCoords = [workCoords[0], mid, workCoords[1]];
            // Update geometry first so split point is valid
            await sdk.DataModel.Segments.updateSegment({
                segmentId: seg.id,
                geometry: { type: 'LineString', coordinates: workCoords }
            });
        }

        // Split at the middle vertex
        const midIdx = Math.ceil(workCoords.length / 2 - 1);
        const splitPoint = { type: 'Point', coordinates: workCoords[midIdx] };

        const [id1, id2] = await sdk.DataModel.Segments.splitSegment({ segmentId: seg.id, splitPoint });
        return [id1, id2];
    }

    // ─── Geometry helpers ────────────────────────────────────────────────────
    // These work in geographic (lon/lat) coordinate space.
    // NOTE: These are the same line-equation helpers as the legacy code —
    // they cannot be replaced by SDK methods as the SDK has no geometry math APIs.
    // Using turf for actual point-offset operations above is the migration path.

    function getEquation(segment) {
        if (segment.x2 === segment.x1) return { x: segment.x1 };
        const slope = (segment.y2 - segment.y1) / (segment.x2 - segment.x1);
        const offset = segment.y1 - slope * segment.x1;
        return { slope, offset };
    }

    function intersectX(eqa, eqb) {
        if (typeof eqa.slope === 'number' && typeof eqb.slope === 'number') {
            if (eqa.slope === eqb.slope) return null;
            const ix = (eqb.offset - eqa.offset) / (eqa.slope - eqb.slope);
            const iy = eqa.slope * ix + eqa.offset;
            return [ix, iy]; // [lon, lat]
        } else if (typeof eqa.x === 'number') {
            return [eqa.x, eqb.slope * eqa.x + eqb.offset];
        } else if (typeof eqb.x === 'number') {
            return [eqb.x, eqa.slope * eqb.x + eqa.offset];
        }
        return null;
    }

  function scriptupdatemonitor() {
    if (WazeToastr?.Ready) {
      // Create and start the ScriptUpdateMonitor
      // For GitHub raw URLs, we need to specify metaUrl explicitly (same as downloadUrl for GitHub)
      const updateMonitor = new WazeToastr.Alerts.ScriptUpdateMonitor(
        scriptName,
        scriptVersion,
        downloadUrl,
        GM_xmlhttpRequest,
        downloadUrl, // metaUrl - for GitHub, use the same URL as it contains the @version tag
        /@version\s+(.+)/i, // metaRegExp - extracts version from @version tag
      );
      updateMonitor.start(2, true); // Check every 2 hours, check immediately

      // Show the update dialog for the current version
      WazeToastr.Interface.ShowScriptUpdate(scriptName, scriptVersion, updateMessage, downloadUrl, forumURL);
    } else {
      setTimeout(scriptupdatemonitor, 250);
    }
  }
  scriptupdatemonitor();
    bootstrap();

})();

/* Changelog 
2026.12.19.02 - Fixed Descartes save error 705 on multi-segment splits:
                 - FIX: `pullCarriagewayEnd()` now moves an existing single-segment dead-end node via
                   `sdk.DataModel.Nodes.moveNode()` before syncing segment geometry with
                   `sdk.DataModel.Segments.updateSegment()`. Previously, `updateSegment()` updated the
                   segment's edge coordinate without moving its existing dead-end node, and
                   `Segments.connectSegments()` reused that unmoved node — leaving both connected
                   segment edges ~13 mm off the node and triggering Descartes error 705 on save.
                 - VERIFY: `verifyConnectedNodes()` now validates exact edge-to-node coordinate
                   equality for both connected segments at every junction (warning on any mismatch).
                 - DEBUG: routed all `console.log` calls through `log()` gated by `DEBUG` (`false`
                   by default; set to `true` to show all console logs in DevTools).
2026.12.01.02 - Added Scripts sidebar tab (`PS🅱️`), two-way distance sync, and smart keyboard shortcut:
                 - SIDEBAR TAB (`sdk.Sidebar.registerScriptTab()`): Mode A single-panel UI using verified
                   WME CSS custom properties (`--background_default`, `--surface_default`, `--content_p1`,
                   `--hairline`, `--primary`), house crimson heading gradient (`#DC143C` → `#7d0b22`) with
                   script name + version, and collapsible cards with 3px cyan accent bars (`#29B6F6`) whose
                   collapse states persist in `localStorage`.
                 - TWO-WAY DISTANCE SYNC: editable gap selector (5–45 m) in the sidebar tab stays synced
                   live with `#segmentsDistance` in the segment edit panel and `metersSplitSegment` in
                   `localStorage`, and `getSelectedDistance()` safely reads the value even when triggered
                   before the segment edit panel mounts.
                 - SMART KEYBOARD SHORTCUT (`sdk.Shortcuts` + `WMEKeyCodes`): single context-aware shortcut
                   that runs Split (drivable two-way segments with equal lanes) or Make Parallel (2+ drivable
                   one-way segments), using `WMEKeyCodes` (`normalize`, `comboCandidates`, `fromEvent`,
                   `equals`, `isResolvableCombo`) as the single source of truth for both inline click-to-record
                   in the sidebar tab and two-way sync with WME's native Keyboard Shortcuts modal.
                 - QUICK GUIDE: added concise usage instructions for both Split and Make Parallel.
2026.12.01.01 - Migrated to official WME SDK async mode (`mode: 'async'`, v2.371+) and native
                 `Segments.connectSegments` (v2.382+):
                 - ASYNC SDK: `getWmeSdk({ mode: 'async', ... })` (`AsyncWmeSDK`); all `DataModel`,
                   `Editing`, `Map`, and `State` calls now resolve via `await` / `Promise.all`, while
                   mutations execute sequentially to preserve ActionManager ordering.
                 - BOOTSTRAP: added `await sdk.State.isReady()` check alongside `Events.once('wme-ready')`
                   so late userscript injection no longer stalls waiting for `wme-ready`.
                 - DROPPED `wme-sdk-plus`: removed `@require`, `initWmeSdkPlus`, and `withTransaction`
                   (unsupported in async mode). Unified `rollbackToUnsavedCount()` across both Split
                   and Make It Parallel failure paths.
                 - PURE SDK JUNCTIONS: replaced legacy `require('Waze/Action/AddNode')`,
                   `W.model.segments.getObjectById`, and `W.model.actionManager.add` with
                   `sdk.DataModel.Segments.connectSegments({ segmentIds, point })` +
                   `verifyConnectedNodes()`. Ensured `pullCarriagewayEnd()` aligns both facing
                   endpoints to exact coordinate equality so `connectSegments` never rejects on
                   sub-millimetre float differences.
                 - BETA SDK HARDENING: added `Editing.isEditingAllowed()` upfront checks, an
                   `isRunning` re-entrancy lock across async boundaries, `Nodes.canEditTurns()`
                   permission checks before `allowNodeTurns()`, single-call `Segments.getAddress()`
                   traffic-side detection, and `seg.isDrivable` + `[9, 15]` road-type filtering.
2026.09.25.10 - Split: a STRAIGHT junction now gets the shared point's perpendicular foot:
                 - REPORT: "where the connected segment is straight ... the added addnode is not
                   parallel/perpendicular to the old shared point". Bends were fine; only the
                   straight-through junction was off.
                 - WHY: parallelJunctionPoint() returns the intersection of the two offset
                   lines, which does not exist when those lines are parallel — i.e. exactly at
                   a straight-through junction. That case returned null and fell back to the
                   cached coordinate: the PREVIOUS carriageway's earlier endpoint rather than a
                   point derived from this junction's node, and unlike every bent junction it
                   also skipped pullCarriagewayEnd. So the straight junction was the one case
                   never positioned from its own shared point.
                 - FIX: the limit of that intersection as the bend closes is the PERPENDICULAR
                   FOOT of the shared node, which is where the previous carriageway's junction
                   end already sits. Return it. A self-check refuses the shortcut with a warning
                   unless that endpoint really is halfD from the node, so nothing is placed on
                   trust.
                 - ADD: logJunctionOffset() splits the node's displacement from the shared point
                   into PERPENDICULAR and ALONG-ROAD metres and warns when a straight junction
                   (edges within 1°) has a non-zero along-road part. Neither existing check could
                   see this: the distance-to-endpoints check reads 0.000m, and the deflection
                   check measures the bend just INSIDE the segment, not the placement.
                 - Harness: the 0° case now expects the perpendicular foot instead of a null
                   fallback, and 0.05°/0.5° were added to show the along-road part vanishing as
                   the junction straightens (0.0011m / 0.0109m, then 0.000000m). The module
                   constants the extracted functions rely on are now injected from the
                   userscript rather than re-typed, so the two cannot drift apart.
2026.09.25.09 - Cleanup: removed three pieces of dead code. No behaviour change.
                 Found by counting every reference to each identifier in the file and
                 ignoring the changelog text itself:
                 - drivableRoadIds — left over from the deactivated road-conversion code and
                   never read. Its own comment said it was "kept for reference", which is how
                   dead code survives.
                 - segLenKm in createSegments() — turf.distance computed for every edge of
                   every split segment and never used; only halfDKm (the gap in km) is needed.
                 - baseDirection — write-only state: declared, reset on every run, assigned at
                   the first junction, logged... and never read. The per-segment line already
                   reports connMode for every junction, so the log loses nothing.
                 Also removed a duplicated blank console.log('') in the test harness.
2026.09.25.08 - Split: the junction check now reports the KINK, not just the distance:
                 - WHY: on the .06 run the placement check printed "to prev end #0 = 0.000m
                   to curr end #14 = 0.000m ok" for a junction that was visibly kinked on the
                   map. When the new carriageway's end is written ONTO the previous
                   carriageway's endpoint, that point IS an endpoint of both segments — so
                   the distance is 0.000m no matter how badly the carriageway is bent there.
                   A point-coincidence check cannot see a snap onto the wrong line.
                 - ADD: junctionDeflectionDeg() — the angle between the edge ending at the
                   junction and the next edge inward — and logAddNodeCheck() prints it for
                   both participating segments. 0.0° means the carriageway runs straight
                   through the node. On a straight road that is the number to read; a
                   junction between two different original segments legitimately shows the
                   road's own bend instead.
                 - This is the measurement that should have caught the kink in the first place,
                   so it is now part of every split run's console output.
2026.09.25.07 - Split: the interior-junction lookup no longer depends on node ids:
                 - FIX: on a real run the shared node was found by intersecting the previous
                   carriageways' node-id sets with the current segment's, and it came back
                   EMPTY ("expected one shared node, got []") for a correct AA junction. The
                   carriageways are freshly split and unsaved, so their from/to node ids are
                   not dependable. The junction is now located GEOMETRICALLY: the shared node
                   is whichever endpoint of the current segment's ORIGINAL geometry lies
                   nearest the previously written carriageway ends. An endpoint IS its node,
                   so no id is needed.
                 - So a straight-through junction is no longer the only fallback — the previous
                   version silently used the cached coordinate for EVERY junction, which is
                   why the placement could still be wrong at a bend.
                 - junctionEndOfOriginal() refuses to guess when the segment's two ends are
                   comparably close (a short segment between two junctions); that falls back
                   to the cached coordinate, which at least stays self-consistent.
                 - HARDENING: the turn-allowance pass now treats a missing node id as missing
                   rather than as "not null", and warns when NONE of the produced segments
                   exposed from/to node ids. The same unsaved-segment behaviour can make that
                   pass a silent no-op, which would leave turns closed at new junctions — the
                   warning makes it visible instead of looking like it worked.
                 - Added junctionEndOfOriginal coverage to tools/junction-miter-test.js.
2026.09.25.06 - Split: interior junction node placed at the carriageways' TRUE intersection:
                 - FIX: at an interior junction of a multi-segment split the node was placed on
                   the PREVIOUS carriageway's own offset endpoint, and the next carriageway's
                   end was snapped onto it. That point lies on only ONE of the two offset
                   lines, so at a bend the following carriageway got dragged off its own
                   line — it kinked at the junction and stopped being parallel, and the node
                   fell away from the shared junction node's perpendicular while the previous
                   carriageway kept its own endpoint. parallelJunctionPoint() now intersects
                   the two offset lines, so BOTH carriageways stay parallel and the node sits
                   where they actually meet: halfD/cos(theta/2) along the bisector, which is
                   exactly halfD perpendicular when the junction is straight through.
                 - Both carriageways' junction endpoints are now written to that point (see
                   pullCarriagewayEnd), so the node, the previous carriageway and the new
                   segment all agree on where the junction is.
                 - The shared node is found by intersecting the node-id SETS of the two
                   carriageways and the current segment, rather than by the from/to A-B
                   convention — one less place that convention can be got wrong.
                 - A straight-through junction makes the two offset lines collinear, so the
                   intersection is undefined; parallelJunctionPoint() returns null there and
                   the cached-coordinate path is used, which is already exact at that angle.
                 - The junction point is computed BEFORE the split, because the current
                   segment's ORIGINAL geometry is needed: once the junction vertex carries the
                   previous carriageway's coordinate, the edge through it is on neither offset
                   line.
                 - Added tools/junction-miter-test.js.
2026.09.25.05 - Split: AddNode junction rule made a single source of truth, and measured:
                 - FIX: the "SDK segment not found" fallback in executeSplitMutations() selected the
                   OPPOSITE end of both carriageways from the live-model path — it read
                   last_coord_left_first where the geometry had been written with
                   last_coord_left_last, and vice versa. On that path the AddNode point was
                   roughly a whole segment length from the junction, so WME had to drag a
                   segment across to meet the new node.
                 - REFACTOR: the AB/AA-vs-BA/BB end convention was duplicated — once as the
                   endpoint adjustment in createSegments(), once as the endpoint read in
                   executeSplitMutations(). It is now junctionAtEnd()/junctionIndex(), so the
                   point handed to AddNode is by construction the coordinate the geometry was
                   written with, including that the two carriageways run in opposite
                   directions (junction at the END of the left geometry, the START of the right).
                 - ADD: logAddNodeCheck() measures, per AddNode, the distance from the chosen
                   point to the nearest end of BOTH participating segments — deliberately
                   convention-free — and console.warns above ADD_NODE_TOLERANCE_M = 0.05m.
                   Run a multi-segment split with DEBUG on and the console now reports the real
                   placement error instead of us assuming it is correct.
                 - ADD: a warning when a segment pair cannot be classified as AB/BA/AA/BB.
                   connMode was only ever assigned, never cleared, so an unmatched pair
                   silently reused the PREVIOUS iteration's mode, aiming the endpoint
                   adjustment at the wrong end. Behaviour is unchanged (it still reuses the
                   mode) but the condition is now visible; whether to skip the join instead
                   needs a real test.
                 - NOTE: the WME SDK still has no AddNode equivalent, so multi-segment junction
                   creation remains on the legacy Waze/Action/AddNode path. Confirmed against
                   the beta docs: the Nodes class exposes only allowNodeTurns / canEdit /
                   canEditTurns / getAll / getById / isVirtual / moveNode — there is no
                   node-creation method, and Segment.geometry is a GeoJSON LineString whose
                   coordinate order relative to fromNodeId/toNodeId is not documented.
                 - ADD: verifyAddNodes() asks the SDK what each dispatched AddNode produced —
                   the node's connectedSegmentIds must be exactly the two participants it was
                   given, and its geometry must match the intended point — because the legacy
                   action reports nothing and could attach to the wrong segments or to none.
                   Nodes.isVirtual() is logged for context only: a node joining exactly two
                   segments is still "virtual" in WME, so true is expected, not a failure.
                 - CAUTION: the placement check compares geometry endpoints, but the SDK does
                   not document which end of a LineString corresponds to fromNodeId. Every
                   inference here rests on the conventional from-node-to-to-node ordering; a
                   real split run is what will confirm it.
2026.09.25.04 - "Make it parallel" now places nodes by ARC LENGTH and rounds convex corners:
                 - FIX: nodes are positioned by walking the guide to the node's arc length and
                   stepping halfD along the LOCAL edge normal there. Previously a guide
                   fraction was mapped onto a fraction of the offset line's own length, which
                   assumed the offset stretches the guide proportionally. It cannot: at a bend
                   each guide leg shortens by a constant halfD*tan(theta/2), so on a corner
                   with uneven legs an interior node slid ALONG the curve. Measured drift at
                   the worst vertex: 15.83m (legs 20m|400m), 13.61m (50m|400m), 7.95m
                   (150m|400m), 6.06m (60 deg, 100m|400m), 2.81m (30 deg, 100m|400m); symmetric
                   corners were already 0.00m. Now ~0 in all cases.
                 - FIX: the convex (outside) side of a bend gets a rounded join — an arc of
                   radius halfD centred on the vertex — instead of a miter. A miter there sits
                   halfD/cos(theta/2) from the vertex because both perpendicular feet fall
                   beyond the edges: measured 24.75m where 17.5m was asked for, at a 90 deg
                   corner on a 35m gap. The concave (inside) side keeps the miter, which is
                   already exact at halfD.
                 - Removed the slice-subdivision step. It sampled extra points along the guide
                   slice, but extra points on a straight edge offset to collinear points, so it
                   never changed the shape — it only inflated the vertex count written into WME.
                 - The old per-vertex offsetGuideLine() is gone. offsetVertexCoords() is the
                   per-vertex form: one entry per guide vertex, each an ARRAY of points (a
                   single miter point, or the points of a rounded join), so it must never be
                   indexed against the guide as a flat list. Nodes and geometry come from
                   offsetPositionAt()/offsetSliceSegment(), which work purely in arc length.
                 - tools/offset-test.js (new) pulls these helpers straight out of this file and
                   asserts (a) every offset point is exactly halfD from the guide, (b) each
                   vertex's node straddles that vertex symmetrically, and (c) the two
                   placement paths agree, so neighbouring segments cannot disagree on a
                   shared node. Its "old shift" column reproduces the pre-fix drift.
2026.09.25.03 - Hardened guide-line handling against repeated coordinates:
                 - FIX: the drawn guide line is de-duplicated (consecutive repeated points
                   dropped) before it is simplified and offset. A repeated point creates a
                   zero-length edge, which leaves the offset's angle bisector undefined and
                   makes turf.bearing() return 0 for that pair. Measured with the harness on
                   a guide with a tripled vertex: the offset used to collapse to a 0.00m
                   clearance vertex (a node sitting on the guide line) and spike to 24.75m;
                   it is now exact like every other case.
                 - The same fix covers determineSideOfLine(), which reads guideCoords[idx]
                   and guideCoords[idx + 1] to get the guide's bearing and would compare two
                   identical points after such a repeat.
                 - Idea and the de-duplication idiom borrowed from WazePT Segments
                   (greasyfork 406000, same original author J0N4S13), which offsets a
                   segment's own polyline in spherical Mercator and mitres corners by
                   intersecting consecutive offset edge lines.
                 - That algorithm was benchmarked against this one and matches it on
                   perpendicular accuracy (17.48m vs 17.50m on a 35m gap; the 2cm gap is its
                   Mercator-vs-ground-metre conversion). It was NOT adopted because
                   offsetPolyline() merges duplicate/collinear edges and so cannot preserve
                   the 1:1 vertex correspondence with the guide that Step 6's per-segment
                   slicing depends on.
2026.09.25.02 - Fixed "Make it parallel" not actually being parallel to the guide line:
                 - FIX: offsetGuideLine() now offsets along the normal to the angle BISECTOR of
                   each vertex's two edges by halfD / cos(theta/2) — the standard miter —
                   instead of stepping halfD along the chord between that vertex's two
                   neighbours. The old form left the offset only halfD * cos(theta/2) from the
                   guide, so the parallel pair pinched at EVERY bend. Measured on a 35m gap
                   with a Node/turf harness: 12.37m at a 90 degree corner (exactly
                   17.5 * cos 45), 15.15m at 60 degrees, and 0.87m where a corner had 20m and
                   400m legs. All vertices are now exactly halfD at every bend tested
                   (straight, 10/30/45/60/90 degrees, uneven legs, and two arcs).
                 - FIX: the chord bearing was only perpendicular when a vertex's two edges were
                   the same length, which is what made the uneven-leg corner collapse. The
                   bisector is perpendicular by construction, and it is computed from summed
                   unit vectors so it avoids the 0/360 degree wrap that averaging bearings
                   would hit.
                 - Miter length is capped (OFFSET_MITER_MAX = 2.0, i.e. deflections up to
                   120 degrees) so a near-reversal cannot fling the offset point outwards.
                   Past the cap a vertex under-offsets slightly instead of spiking.
                 - The harness lives outside the repo and extracts this function straight from
                   the userscript, so it measures the shipped code rather than a copy.
2026.09.25.01 - Re-added the wme-sdk-plus dependency (pinned to v1.4.1) and grouped both
                 features into single-undo transactions:
                 - ADD: @require for wme-sdk-plus @0b212bca, initialised with
                   initWmeSdkPlus(sdk, { hooks: ['Editing.Transactions'] }) once the SDK is
                   ready. That module supplies Editing.beginTransaction /
                   commitTransaction / cancelTransaction / doActions, for which the native
                   SDK has no equivalent (sdk.Editing only exposes undo / redo / undoAll).
                 - CHANGE: a split and a "make it parallel" run are now each ONE undo entry
                   instead of one per segment / node / turn mutation.
                 - CHANGE: failures now roll back atomically — a throw inside the
                   transaction discards every change that run had made, so a half-split road
                   or a partially reshaped junction can no longer be left behind.
                   executeSplit() gained a try/catch for this. The delta-based rollback in
                   applyMakeParallel() is retained solely as the no-transaction-support
                   fallback (it is a no-op after a transaction cancel).
                 - REFACTOR: executeSplit()'s mutation phase moved to executeSplitMutations()
                   so it can be handed to withTransaction() as a single synchronous
                   callback; applyMakeParallelCore() now returns true/false (false = a
                   pre-mutation validation abort) rather than raising its own success toast.
                 - Supersedes the 2026.07.26.02 note about doActions being unavailable: that
                   was a missing initWmeSdkPlus() call, not an absent method.
2026.09.24.01 - Hardened & tidied "Make it parallel":
                 - FIX: segment endpoints are now reconciled with the moved node positions
                   before geometry is written, so node and geometry always agree (no gaps or
                   kinks at shared nodes). Applies to every node, not just cross-side ones.
                 - FIX: turns are snapshotted before the move and the captured state (allowed
                   AND forbidden) is re-applied afterwards, instead of blanket
                   allowNodeTurns() which un-forbade unrelated turn restrictions at every
                   touched node. Each turn is restored in its own try/catch so one rejected
                   turn cannot abandon the rest, and nodes without turn-edit permission are
                   skipped.
                 - FIX: offsetGuideLine() averages middle-vertex bearings across the 0°/360°
                   wrap, which spiked the offset on north-crossing guides; now uses the
                   neighbour chord (turf.bearing(prev, next)).
                 - FIX: the distance input is validated (finite, > 0, <= 200m) in both entry
                   points, and a failure anywhere in the run now rolls back via
                   Editing.undo() — stopping as soon as the unsaved-change count stops
                   falling, so it can never revert edits made before the run.
                 - Guarded against starting a draw while one is already in progress, and
                   against a distance that would collapse a selected segment to a point
                   (checked before any mutation, so nothing needs rolling back).
                 - Cleanup: selected segments are cached (removes the O(n²) getById scan in
                   chain detection), validation uses nearestPointOnLine().properties.location
                   instead of a lineSlice+length round-trip per endpoint, the unused
                   totalSpanDeg/guideLineDbg rebuilds and the unreachable slice-direction
                   branch are gone, node/geometry state uses Maps instead of plain objects,
                   and all trace logging is gated behind DEBUG (false).
2026.07.27.11 - Removed cross-side node alignment (caused lane crossing). Keep per-side
                 projection ranges to prevent segment shortening. Independent chains on
                 opposite sides stay fully separate.
2026.07.27.10 - Fixed "Make it parallel" segment shortening: use per-side projection ranges
                 for fraction calculation (prevents clipping). Align paired junction nodes
                 across side groups in a post-processing step instead.
2026.07.27.09 - Fixed "Make it parallel" node misalignment: average projection positions of
                 paired segments across side groups.
2026.07.27.08 - Fixed "Make it parallel" node misalignment across lanes: use a shared global
                 projection range for both side groups when 2 chains exist. Nodes at the same
                 position along the road now get matching fractions on both offset lines.
2026.07.27.07 - Fixed "Make it parallel" collapse with many segments: make each chain internally
                 consistent before cross-side detection. Mixed-side segments within a chain
                 now get forced to the chain's own majority side, preventing cross-side nodes
                 from triggering a global collapse to one side.
2026.07.27.06 - Fixed "Make it parallel" chain-side swapping: when 2 chains detect on the same
                 side, the chain FURTHER from the guide line stays on its detected side; the
                 CLOSER chain flips. This preserves the physically outermost chain's natural side.
2026.07.27.05 - Fixed "Make it parallel" overlap on same-side independent chains: detect
                 independent chains (segments not sharing nodes). When exactly 2 chains
                 exist, assign opposite sides so they spread outward as a parallel pair.
2026.07.27.04 - Fixed "Make it parallel" majority-side causing overlap on independent chains:
                 only force to majority side when cross-side shared nodes exist. Independent
                 chains on opposite sides (no shared nodes) keep their original sides.
2026.07.27.03 - Fixed "Make it parallel" cross-side distortion: force all selected segments
                 to the same side of the guide line (majority vote) when cross-side nodes
                 exist, preventing V-shaped kinks at shared nodes.
2026.07.27.02 - Fixed "Make it parallel" shape fidelity: restructured to compute segment
                 geometries first (offset-line slicing), then derive node positions from
                 slice endpoints. Follows guide line curvature without kinking.
2026.07.27.01 - Fixed "Make it parallel" kinking on curves: replaced chain-based offset-line slicing
                 with per-vertex projection (RA Util pattern).
2026.07.26.02 - Added "Make it parallel" feature: select two or more one-way segments, click the button, draw a guide line via sdk.Map.drawLine(), and the segments become parallel to the guide line at the specified distance apart. Includes automatic side detection (left/right of guide line), endpoint node movement, and full undo support. Reuses the existing distance dropdown. Cancelling the drawing (Escape) is silently ignored.
                 Fixed sdk.Editing.doActions not a function error: removed wme-sdk-plus dependency. Each SDK mutation call (updateSegment, moveNode, allowNodeTurns) creates its own undo action — matching the existing split feature pattern.
2026.06.29.01 - Fixed issue with lane count and able to split segments with equal number of defined lanes on both sides. Added a check to ensure that the segment has equal or zero defined lane on each side before proceeding with the split.
2026.03.31.01 - Replaced broken segment-address country detection with sdk.Countries.getTopCountry().
                 The SDK Segment interface has no .address property, so seg?.address?.country was
                 always undefined. detectTrafficSide() now calls sdk.Countries.getTopCountry()
                 directly and reads isLeftHandTraffic from the returned Country object.
                 Both LHT and RHT countries are now correctly detected and carriageways are
                 placed on the proper physical sides of the road.
 2026.03.30.08 - Fixed traffic-side detection caching bug: isTrafficSideDetected flag caused RHT
                 countries to be treated as LHT when the editor was previously used in an
                 LHT country in the same session. Removed the flag so detection always
                 re-runs per split. Segment address is now checked first (most accurate);
                 sdk.Countries.getTopCountry() is the fallback. Country name is now logged.
 2026.03.30.07 - Added left-hand vs right-hand traffic detection via sdk.Countries.getTopCountry().
                 Bearing offsets in createSegments() are now swapped for RHT countries so
                 carriageways are placed on the correct physical sides of the road.
 2026.03.30.06 - Removed getPermalink(): clipboard output is not consumed by any external tool,
                 so the permalink field is unnecessary. Removed sdk.Map.getPermalink() call,
                 async/await from direction-copy button handlers, and the helper function.
 2026.03.30.04 - Removed legacy require('Waze/Action/UpdateObject') and fwdTurnsLocked /
                 revTurnsLocked actions: these are UI-only verification flags that do not
                 affect functional correctness. sdk.DataModel.Nodes.allowNodeTurns already
                 sets the final turn state correctly. AddNode is now the only remaining
                 legacy action (no SDK splitSegment equivalent for multi-seg junctions). 2026.03.30.03 - Replaced legacy ModifyAllConnections with sdk.DataModel.Nodes.allowNodeTurns
                 for multi-segment mode (now consistent with single-segment path).
                 Replaced W.model.segments.getObjectById + .attributes.geometry.components +
                 W.userscripts.toGeoJSONGeometry for junction coord reading with
                 sdk.DataModel.Segments.getById + .geometry.coordinates (GeoJSON-native).
                 W.model.segments.getObjectById retained only where AddNode / UpdateObject
                 legacy actions require internal WME objects.
 2026.03.30.02 - Fixed multi-segment split: only the first segment was being split.
                 Fixes:
                   - orderSegments: loop now uses a Set + loop-guard to avoid breaking
                     the chain on disconnected or already-visited segments.
                   - executeSplit: added legacy require('Waze/Action/UpdateObject') to
                     lock turns (fwdTurnsLocked/revTurnsLocked) on each produced segment
                     before AddNode is dispatched — required for junction nodes to form.
                   - AddNode junction coordinates now read directly from the updated WME
                     segment geometry (.attributes.geometry.components) instead of
                     the cached coord variables, matching legacy behaviour exactly.
                   - All collected actions (AddNode + UpdateObject) dispatched together
                     after the split loop, before ModifyAllConnections.
                 Added verbose console.debug logs throughout for easier diagnosis.
 2026.03.30.01 - Migrated from legacy WME API to WME SDK.
                 Geometry math migrated from OpenLayers to turf.js.
                 clipboard copy migrated from execCommand to GM_setClipboard.
*/
