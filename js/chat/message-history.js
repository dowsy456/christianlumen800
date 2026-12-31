/* chat/message-history: methods register before ordered initialization. */
(function (App) {
  "use strict";
App.detachMessages = function () {
  App.chatTouchScrolling = false;
  App.releaseMessageMedia?.();
  App.messageAvatarObserver?.disconnect();
  App.messageAvatarRows?.clear();
  App.cleanupRoomMessageLoad?.();
  App.cleanupRoomMessageLoad = null;
  App.watchMessageHistoryPage = null;
  App.historyAtLiveTail = null;
  App.releaseMessageWindowKeys = null;
  App.resetMessageWindowToTail = null;
  App.cancelRoomEntryScroll?.();
  clearTimeout(App.historyEdgeRetryTimer);
  App.historyEdgeRetryTimer = null;
  App.historyEdgeRetryCount = 0;
  App.historyEdgeConsumed = false;
  App.historyInputDirection = null;
  App.historyGesture = 0;
  App.stopChatBottomFollowing?.();
  App.stopReadReceipts?.();
  App.stopPinnedMessages?.();
  try {
    document.querySelectorAll(".msg-row").forEach(row => row.__stickerUnsubscribe?.());
  } catch {}
  try {
    App.stopLiveUserListeners();
  } catch {}
  App.cancelMessageMediaRefreshesForRoom();
  App.roomLoadingSeq += 1;
  App.roomLoadingActive = false;
  try {
    App.$("room-loading-state")?.remove();
  } catch {}
  App.scheduleRoomEmptyStateSync();
  if (App.msgAddedRef && App.msgCb) App.msgAddedRef.off("child_added", App.msgCb);
  if (App.msgRef && App.msgChangedCb) App.msgRef.off("child_changed", App.msgChangedCb);
  if (App.msgRef && App.msgRemovedCb) App.msgRef.off("child_removed", App.msgRemovedCb);
  if (App.msgRef && App.msgValCb) App.msgRef.off("value", App.msgValCb);
  App.msgAddedRef = null;
  App.msgRef = null;
  App.msgCb = null;
  App.msgChangedCb = null;
  App.msgRemovedCb = null;
  App.msgValCb = null;
  App.renderedMsgKeys.clear();
  App.msgElByKey.clear();
  App.msgDataByKey.clear();
  App.replyTargetPreviewCache.clear();
  App.replyTargetHydratePending.clear();
  App.closeMsgMenu(true);
  App.cancelEditMessage({
    quiet: true
  });
  App.clearReplyState({
    quiet: true
  });
  App.unlockChatScroll();

  // reset history/prefetch state (prevents cross-room leakage)
  App.msgHistoryRoomId = null;
  App.msgInitialTailPending = false;
  App.msgOldestKey = null;
  App.msgLoadingOlder = false;
  App.msgLoadingNewer = false;
  App.msgHasNewerHistory = false;
  App.msgAllHistoryLoaded = false;
  App.messagePageCache?.clear();
  App.msgPrefetchLeft = 0;

  // reset bulk batching
  App.bulkLoading = true;
  App.bulkMsgFrag = document.createDocumentFragment();
  if (App.bulkMsgFlushRaf) {
    try {
      cancelAnimationFrame(App.bulkMsgFlushRaf);
    } catch {}
    App.bulkMsgFlushRaf = 0;
  }
};
App.firebasePushKeyTimestamp = function (key) {
  const raw = String(key || "");
  if (!/^[\w-]{20}$/.test(raw)) return 0;
  let timestamp = 0;
  for (let i = 0; i < 8; i++) {
    const digit = App.FIREBASE_PUSH_KEY_CHARS.indexOf(raw[i]);
    if (digit < 0) return 0;
    timestamp = timestamp * 64 + digit;
  }
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : 0;
};
App.getMessageSortTimestamp = function (msg, key = msg?._key || msg?.key || "") {
  const keyTimestamp = App.firebasePushKeyTimestamp(key);
  const createdAt = Number(msg?.createdAt) || Number(msg?.system?.createdAt);
  if (Number.isFinite(createdAt) && createdAt > 0 && createdAt <= 8640000000000000) {
    // Older call-end logs used the sender's wall clock. An event cannot happen
    // after its server-adjusted push key was allocated; repair that display
    // order without rewriting or deleting the historical record.
    return msg?.t === "system" && keyTimestamp ? Math.min(createdAt, keyTimestamp) : createdAt;
  }
  return keyTimestamp;
};
App.compareMessageKeys = function (a, b) {
  const ak = String(a || "");
  const bk = String(b || "");
  if (ak === bk) return 0;
  return ak < bk ? -1 : 1;
};
App.compareMessageSortValues = function (aTimestamp, aKey, bTimestamp, bKey) {
  const at = Number(aTimestamp) || 0;
  const bt = Number(bTimestamp) || 0;
  if (at !== bt) return at < bt ? -1 : 1;
  return App.compareMessageKeys(aKey, bKey);
};
App.compareMessagesChronologically = function (a, b) {
  const ak = String(a?._key || a?.key || "");
  const bk = String(b?._key || b?.key || "");
  return App.compareMessageSortValues(App.getMessageSortTimestamp(a, ak), ak, App.getMessageSortTimestamp(b, bk), bk);
};
App.insertMessageRowChronologically = function (target, row) {
  if (!target?.appendChild || !row) return row;
  const msgKey = String(row.dataset?.msgkey || "");
  const sortTs = Number(row.dataset?.sortts) || 0;
  const last = target.lastElementChild;
  if (!last || last !== row && last.dataset?.msgkey && App.compareMessageSortValues(sortTs, msgKey, Number(last.dataset.sortts) || 0, last.dataset.msgkey) >= 0) {
    target.appendChild(row);
    return row;
  }
  let before = null;
  let node = target.firstChild;
  while (node) {
    if (node !== row) {
      const nodeKey = String(node.dataset?.msgkey || "");
      const nodeTs = Number(node.dataset?.sortts) || 0;
      if (nodeKey && App.compareMessageSortValues(sortTs, msgKey, nodeTs, nodeKey) < 0) {
        before = node;
        break;
      }
    }
    node = node.nextSibling;
  }
  if (before && before.parentNode === target) target.insertBefore(row, before);else target.appendChild(row);
  return row;
};
App.mountMessageFragment = function (fragment) {
  const list = App.messagesListEl;
  if (!fragment?.firstElementChild || !list) return;
  const first = list.querySelector(":scope > .msg-row"), last = list.lastElementChild;
  const compare = (a, b) => App.compareMessageSortValues(Number(a.dataset.sortts), a.dataset.msgkey, Number(b.dataset.sortts), b.dataset.msgkey);
  // Most pages are contiguous in both key and display order. Mount those
  // as one DOM change. Clock-skewed messages still use the canonical sorter.
  if (!first || last?.dataset.msgkey && compare(last, fragment.firstElementChild) <= 0) list.append(fragment);
  else if (compare(fragment.lastElementChild, first) <= 0) list.insertBefore(fragment, first);
  else for (const row of Array.from(fragment.children)) App.insertMessageRowChronologically(list, row);
};
App.flushBulkMessageRowsToList = function () {
  App.mountMessageFragment(App.bulkMsgFrag);
};
App.replaceMessageRowByKey = function (msg) {
  const key = String(msg?._key || "");
  if (!key) return;
  App.syncMessagePinMenu?.(msg);
  const old = App.msgElByKey.get(key);
  if (!old) return;
  if (App.patchMessageUploadCards?.(old, msg, App.msgDataByKey.get(key))) {
    App.msgDataByKey.set(key, msg);
    return;
  }
  App.releaseMessageMedia?.(old);
  const parent = old.parentNode;
  try {
    old.__stickerUnsubscribe?.();
  } catch {}
  try {
    App.messageAvatarObserver?.unobserve(old);
    old.remove();
  } catch {}
  App.msgElByKey.delete(key);
  App.msgDataByKey.delete(key);

  // Reinsert through the canonical timestamp/key sorter. Server timestamp
  // resolution can legitimately move an optimistic row after acknowledgement.
  App.appendMessageRow(msg, {
    target: parent || App.messagesListEl,
    suppressScroll: true
  });
  if (App.replyState && String(App.replyState.key || "") === key) App.updateReplyBarPreview();
};
App.scheduleBulkMessageFlush = function () {
  if (!App.bulkLoading || !App.bulkMsgFrag || !App.messagesListEl) return;
  if (App.msgInitialTailPending) return;
  if (App.roomLoadingActive && App.$("room-loading-state")) return;
  if (App.bulkMsgFlushRaf) return;
  App.bulkMsgFlushRaf = requestAnimationFrame(() => {
    App.bulkMsgFlushRaf = 0;
    if (!App.bulkLoading || !App.bulkMsgFrag || !App.messagesListEl) return;
    if (App.msgInitialTailPending) return;
    if (App.roomLoadingActive && App.$("room-loading-state")) return;
    if (App.bulkMsgFrag.childNodes.length) App.flushBulkMessageRowsToList();
    App.bulkMsgFrag = document.createDocumentFragment();
  });
};
App.readMessagePage = function (room, direction, cursor) {
  const cache = App.messagePageCache ||= new Map();
  const key = `${room}:${direction}:${cursor}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < 20000) return cached.promise;
  let query = App.db.ref(`messages/${room}`).orderByKey();
  query = direction === "older" ? query.endAt(cursor).limitToLast(App.MSG_PAGE_SIZE + 1) : query.startAt(cursor).limitToFirst(App.MSG_PAGE_SIZE + 1);
  const entry = { at: Date.now(), promise: null };
  entry.promise = query.once("value").then(snapshot => {
    // Bound cache residency without building a second, potentially multi-MB
    // JSON string on the scroll thread. Stop at the first oversized record.
    let remaining = 512000;
    function count(value) {
      if (typeof value === "string") remaining -= value.length + 2;
      else if (value && typeof value === "object") {
        for (const field of Object.keys(value)) {
          remaining -= field.length + 4;
          count(value[field]);
          if (remaining < 0) break;
        }
      } else remaining -= 16;
    }
    // Decode the snapshot once. Keep at most the 50 nearest records even
    // when Firebase no longer returns our inclusive boundary key.
    const items = [];
    snapshot.forEach(child => {
      if (!child.key || child.key === cursor) return;
      const value = child.val();
      if (!value) return;
      if (remaining >= 0) {
        remaining -= String(child.key).length + 4;
        count(value);
      }
      items.push({ ...value, _key: child.key });
    });
    if (remaining < 0 && cache.get(key) === entry) cache.delete(key);
    return {
      full: snapshot.numChildren() >= App.MSG_PAGE_SIZE + 1,
      items: direction === "older" ? items.slice(-App.MSG_PAGE_SIZE) : items.slice(0, App.MSG_PAGE_SIZE)
    };
  }).catch(error => {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  });
  cache.set(key, entry);
  while (cache.size > 6) cache.delete(cache.keys().next().value);
  return entry.promise;
};
App.invalidateMessageHistory = function (room, { resetTail = true } = {}) {
  if (room !== App.msgHistoryRoomId) return;
  App.messagePageCache?.clear();
  App.msgHistoryRevision = (App.msgHistoryRevision || 0) + 1;
  App.msgLoadingOlder = false;
  App.msgLoadingNewer = false;
  if (resetTail) {
    App.msgHasNewerHistory = false;
    App.msgAllHistoryLoaded = false;
    App.resetMessageWindowToTail?.();
  }
};
// Start preparing the next window before a phone reaches its hard scroll edge.
// Cold room-entry never preloads another page merely because the viewport is tall.
function historyEdgeDistance() {
  if (!App.chatScrollUserReading || document.body.dataset.mobileUi !== "1") return 140;
  return Math.max(140, Math.min(440, Math.ceil((App.messagesEl?.clientHeight || 0) * 0.55)));
}
// Scroll offsets live in the pane's layout coordinates. Projected client
// rectangles on the curved desktop can be hundreds of pixels off after a
// long prepend. The timeline's positioned ancestor is the scroll host.
function messageTop(row) {
  if (row.offsetParent === App.messagesEl) return row.offsetTop;
  // A different containing block may be introduced by a companion layout.
  let top = 0;
  for (let node = row; node; node = node.offsetParent) {
    if (node === App.messagesEl) return top;
    top += node.offsetTop;
  }
  return row.getBoundingClientRect().top - App.messagesEl.getBoundingClientRect().top + App.messagesEl.scrollTop;
}
App.messageRowOffset = row => messageTop(row) - App.messagesEl.scrollTop;
App.getMessageWindowAnchor = function () {
  if (!App.messagesEl || !App.messagesListEl) return null;
  const top = App.messagesEl.scrollTop;
  const rows = App.messagesListEl.children;
  let start = 0, end = rows.length;
  while (start < end) {
    const index = (start + end) >>> 1;
    if (messageTop(rows[index]) + rows[index].offsetHeight > top) end = index;
    else start = index + 1;
  }
  let row = rows[start];
  while (row && !row.dataset.msgkey) row = row.nextElementSibling;
  return row ? { row, offset: messageTop(row) - top, key: row.dataset.msgkey } : null;
};
App.restoreMessageWindowAnchor = function (anchor) {
  const host = App.messagesEl;
  if (!anchor || !host?.clientHeight) return;
  const row = anchor.row?.isConnected ? anchor.row : App.msgElByKey.get(anchor.key);
  if (!row?.isConnected) return;
  const next = messageTop(row) - anchor.offset;
  // Browser anchoring may already have restored this position. Reassigning
  // scrollTop unnecessarily can cancel native touch momentum.
  if (Math.abs(next - host.scrollTop) > .5) host.scrollTop = next;
};
function rememberScrollMetrics(host) {
  App.chatScrollLastMetrics = { top: host.scrollTop, height: host.clientHeight, width: host.clientWidth, content: host.scrollHeight };
}
function settlePageMedia(host) {
  const anchor = App.chatScrollReadingAnchor, last = App.chatScrollLastMetrics;
  if (!anchor || !last || App.chatScrollFollowing || last.content === host.scrollHeight) return;
  // A thumbnail from a previous batch can acquire its real size before
  // the next paint. On touch, keep any motion since our previous measurement
  // and compensate only for the layout shift above the finger.
  const motion = App.chatTouchScrolling && document.body.dataset.mobileUi === "1" ? host.scrollTop - last.top : 0;
  App.restoreMessageWindowAnchor({ ...anchor, offset: anchor.offset - motion });
}
App.trimMessageWindow = function (side = "oldest", reserve = 0, anchor = null) {
  const limit = Math.max(0, App.MSG_WINDOW_LIMIT - reserve);
  if (App.msgElByKey.size <= limit) return;
  const keys = Array.from(App.msgElByKey.keys()).sort(App.compareMessageKeys);
  const anchorIndex = anchor ? keys.indexOf(anchor.row.dataset.msgkey) : -1;
  if (side === "newest" && anchorIndex >= limit) side = "oldest";
  else if (side === "oldest" && anchorIndex >= 0 && anchorIndex < keys.length - limit) side = "newest";
  const remove = side === "newest" ? keys.slice(limit) : keys.slice(0, keys.length - limit);
  for (const key of remove) {
    const row = App.msgElByKey.get(key);
    App.releaseMessageMedia?.(row);
    row?.querySelectorAll("audio,video").forEach(media => { try { media.pause(); media.removeAttribute("src"); media.load(); } catch {} });
    try { row?.__stickerUnsubscribe?.(); } catch {}
    App.messageAvatarObserver?.unobserve(row);
    App.messageAvatarRows?.delete(row);
    App.cancelMessageMediaRefresh(App.currentRoomId, key);
    row?.remove();
    App.msgElByKey.delete(key); App.msgDataByKey.delete(key); App.renderedMsgKeys.delete(key);
    App.replyTargetPreviewCache.delete(`${App.currentRoomId}:${key}`);
  }
  if (side === "newest") App.msgHasNewerHistory = true;
  else App.msgAllHistoryLoaded = false;
  App.msgOldestKey = side === "newest" ? keys[0] : keys[remove.length];
  App.releaseMessageWindowKeys?.(remove);
};
App.maintainLiveMessageWindow = function () {
  if (App.bulkLoading || App.msgLoadingOlder || App.msgLoadingNewer || App.msgHasNewerHistory || App.msgElByKey.size <= App.MSG_WINDOW_LIMIT) return;
  const anchor = App.getMessageWindowAnchor();
  const rows = Array.from(App.messagesListEl.children).filter(row => row.dataset.msgkey);
  // If the reader is near the oldest edge, keep their position and let newer
  // pages become available below; otherwise retire the oldest offscreen rows.
  const anchorIndex = anchor ? rows.indexOf(anchor.row) : rows.length;
  App.trimMessageWindow(anchorIndex >= 0 && anchorIndex < rows.length - App.MSG_WINDOW_LIMIT ? "newest" : "oldest");
  App.restoreMessageWindowAnchor(anchor);
};
function nearHistoryEdge(older) {
  return older ? App.messagesEl.scrollTop <= historyEdgeDistance() : App.isNearBottom(220);
}
function edgeRetry(older, current, gesture) {
  if (App.historyEdgeRetryTimer || App.historyEdgeRetryCount) return;
  App.historyEdgeRetryCount = 1;
  App.historyEdgeRetryTimer = setTimeout(() => {
    App.historyEdgeRetryTimer = null;
    if (!current() || gesture !== App.historyGesture || !nearHistoryEdge(older)) return;
    App.historyEdgeConsumed = false;
    App.maybeLoadOlderMessages();
  }, 1200);
}
// One gesture owns one inclusive cursor read in either direction. Mount
// nearest rows first in short frames, keeping the existing 150-row window
// bounded *between* frames too. A late image, live edit or direction change
// cannot reuse the finger position from before a network round trip.
async function loadHistoryPage(older, { fromEdge = false, prefetch = false } = {}) {
  const room = App.msgHistoryRoomId, seq = App.roomLoadingSeq, revision = App.msgHistoryRevision;
  if (!App.currentUser || !room || room !== App.currentRoomId || App.getStoredPlace() !== `room:${room}` ||
      App.msgInitialTailPending || App.msgLoadingOlder || App.msgLoadingNewer ||
      (older ? App.msgAllHistoryLoaded : !App.msgHasNewerHistory)) return;
  if (prefetch && !App.msgPrefetchLeft) return;
  if (prefetch) App.msgPrefetchLeft--;
  const cursor = older && App.msgOldestKey || Array.from(App.renderedMsgKeys).sort(App.compareMessageKeys).at(older ? 0 : -1);
  if (!cursor || fromEdge && App.historyEdgeConsumed) return;
  const liveRevision = App.msgLiveRevision, gesture = App.historyGesture;
  const current = () => App.currentRoomId === room && App.msgHistoryRoomId === room &&
    App.roomLoadingSeq === seq && App.msgHistoryRevision === revision;
  const loading = older ? "msgLoadingOlder" : "msgLoadingNewer";
  App[loading] = true;
  if (fromEdge) App.historyEdgeConsumed = true;
  const mounted = [];
  let failed = false;
  try {
    const page = await App.readMessagePage(room, older ? "older" : "newer", cursor);
    if (!current() || fromEdge && !nearHistoryEdge(older)) return;
    App.historyEdgeRetryCount = 0;
    const items = page.items.filter(item => !App.renderedMsgKeys.has(item._key) &&
      (!App.isValidChatMessageRecord || App.isValidChatMessageRecord(item)));
    const pageMessages = new Map(items.map(item => [item._key, item]));
    if (older) items.reverse();
    // A detached 50-row fragment still forces a single expensive style/layout
    // pass when measured. Include layout in the frame budget and adapt the
    // next batch to its measured cost. No placeholder heights are estimated.
    let batchSize = 8;
    for (let index = 0; index < items.length;) {
      await App.nextPaint();
      if (!current()) return;
      const start = performance.now();
      if (fromEdge && mounted.length) settlePageMedia(App.messagesEl);
      const anchor = App.getMessageWindowAnchor();
      const fragment = document.createDocumentFragment();
      const end = Math.min(index + batchSize, items.length);
      do {
        const item = items[index++];
        if (App.renderedMsgKeys.has(item._key)) continue;
        const row = App.appendMessageRow(item, { target: fragment, suppressScroll: true, pageMessages });
        if (!row) continue;
        App.renderedMsgKeys.add(item._key);
        mounted.push(item);
        if (older) App.msgOldestKey = item._key;
        if (App.messageHasPendingChunkedMedia(App.msgDataByKey.get(item._key) || item))
          App.scheduleMessageMediaRefresh(room, item._key, 120);
      } while (index < end && performance.now() - start < 4);
      App.trimMessageWindow(older ? "newest" : "oldest", 0, fromEdge ? anchor : null);
      App.mountMessageFragment(fragment);
      App.restoreMessageWindowAnchor(anchor);
      if (!App.chatScrollFollowing && anchor?.row.isConnected) App.chatScrollReadingAnchor = anchor;
      rememberScrollMetrics(App.messagesEl);
      const cost = performance.now() - start;
      if (cost > 10) batchSize = Math.max(3, Math.floor(batchSize * .7));
      else if (cost < 6) batchSize = Math.min(12, batchSize + 2);
    }
    if (older) {
      if (!page.full && (!items.length || App.renderedMsgKeys.has(items.at(-1)._key))) App.msgAllHistoryLoaded = true;
    } else {
      // A live arrival during the snapshot may be absent from the page.
      // Resume realtime appending only when no gap remains to the tail.
      const last = items.at(-1)?._key || cursor;
      App.msgHasNewerHistory = !App.renderedMsgKeys.has(last) ||
        !App.historyAtLiveTail?.(last) && (page.full || liveRevision !== App.msgLiveRevision);
    }
  } catch (error) {
    failed = true;
    console.warn("Message history unavailable", error?.code);
    if (fromEdge && current()) edgeRetry(older, current, gesture);
  } finally {
    if (current()) {
      App[loading] = false;
      // Only the portion still represented in this window needs live edits.
      const retained = mounted.filter(item => App.renderedMsgKeys.has(item._key));
      if (retained.length) App.watchMessageHistoryPage?.(retained);
      App.captureChatReadingAnchor();
      App.maintainLiveMessageWindow?.();
      App.queueReadReceiptSync?.();
      if (!failed && fromEdge && gesture !== App.historyGesture) App.maybeLoadOlderMessages();
    }
  }
}
App.loadNewerMessagesPage = options => loadHistoryPage(false, options);
App.loadOlderMessagesPage = options => loadHistoryPage(true, options);
App.maybeLoadOlderMessages = function () {
  if (!App.messagesEl || !App.currentRoomId || App.currentRoomId !== App.msgHistoryRoomId ||
      App.historyEdgeConsumed || App.roomEntryScroll || App.msgLoadingOlder || App.msgLoadingNewer || App.msgInitialTailPending) return;
  if (Date.now() < (App.suppressHistoryAutoLoadUntil || 0)) return;
  // A short viewport can be both near the top and the bottom. Give an explicit
  // upward read priority or newer paging can permanently starve older history.
  if (App.chatScrollUserReading && App.historyInputDirection !== "newer" && !App.msgAllHistoryLoaded && App.messagesEl.scrollTop <= historyEdgeDistance()) {
    void App.loadOlderMessagesPage({ fromEdge: true });
  } else if (App.historyInputDirection !== "older" && App.msgHasNewerHistory && App.isNearBottom(220)) {
    void App.loadNewerMessagesPage({ fromEdge: true });
  }
};
App.isNearBottom = function (thresholdPx = 160) {
  if (!App.messagesEl) return true;
  const dist = App.messagesEl.scrollHeight - (App.messagesEl.scrollTop + App.messagesEl.clientHeight);
  return dist <= thresholdPx;
};
App.isAutoScrollSuspended = function () {
  return Date.now() < (App.suspendAutoScrollUntil || 0);
};
App.canAutoScrollInCurrentRoom = function ({
  ignoreSuspension = false
} = {}) {
  if (!App.autoScrollEnabled) return false;
  if (!ignoreSuspension && App.isAutoScrollSuspended()) return false;
  const placeNow = App.getStoredPlace() || "";
  return !!(placeNow.startsWith("room:") && App.currentRoomId && App.messagesEl);
};
App.shouldAutoScrollNow = function (wasNearBottom) {
  if (!App.canAutoScrollInCurrentRoom()) return false;
  return !App.chatScrollUserReading && !!(App.chatScrollFollowing || wasNearBottom);
};
App.captureChatReadingAnchor = function () {
  const list = App.messagesEl;
  if (!list?.clientHeight || App.chatScrollFollowing) return;
  const anchor = App.getMessageWindowAnchor();
  if (anchor) App.chatScrollReadingAnchor = anchor;
};
App.stopChatBottomFollowing = function () {
  if (App.roomEntryScroll?.ready) App.cancelRoomEntryScroll?.();
  const alreadyReading = App.chatScrollUserReading && !App.chatScrollFollowing;
  App.chatScrollFollowing = false;
  App.chatScrollUserReading = true;
  App.stickyBottomPinUntil = 0;
  if (App.stickyBottomPinRaf) cancelAnimationFrame(App.stickyBottomPinRaf);
  App.stickyBottomPinRaf = 0;
  if (!alreadyReading || !App.chatScrollReadingAnchor) App.captureChatReadingAnchor();
};
App.canFollowChatBottom = function (threshold = 220) {
  return App.canAutoScrollInCurrentRoom() && !App.chatScrollUserReading && (App.chatScrollFollowing || App.isNearBottom(threshold));
};
App.setMessagesScrollBottom = function () {
  const list = App.messagesEl;
  if (!list?.clientHeight || !list.clientWidth) return;
  try {
    const height = list.clientHeight, content = list.scrollHeight;
    if (content - height - list.scrollTop > 0.5) list.scrollTop = content;
    App.chatScrollLastMetrics = { top: list.scrollTop, height, width: list.clientWidth, content };
  } catch {}
};
// Room entry always reveals the latest message. Auto Scroll controls subsequent
// reading, so this short settling anchor has its own room/generation boundary.
App.cancelRoomEntryScroll = function () {
  clearTimeout(App.roomEntryScroll?.settleTimer);
  if (App.roomEntryScrollRaf) cancelAnimationFrame(App.roomEntryScrollRaf);
  App.roomEntryScrollRaf = 0;
  App.roomEntryScroll = null;
};
App.beginRoomEntryScroll = function (seq, roomId) {
  App.cancelRoomEntryScroll();
  App.roomEntryScroll = { seq, roomId, ready:false, quietUntil:0, limit:0, metrics:"" };
};
App.scheduleRoomEntryScroll = function () {
  const entry = App.roomEntryScroll;
  if (!entry?.ready || App.roomEntryScrollRaf) return;
  App.roomEntryScrollRaf = requestAnimationFrame(() => {
    App.roomEntryScrollRaf = 0;
    if (entry !== App.roomEntryScroll) return;
    if (entry.seq !== App.roomLoadingSeq || entry.roomId !== App.currentRoomId || App.getStoredPlace() !== `room:${entry.roomId}`) {
      App.cancelRoomEntryScroll(); return;
    }
    const list = App.messagesEl;
    if (App.bulkLoading || !list?.clientHeight || !list.clientWidth) return;
    const now = Date.now();
    const metrics = `${list.clientWidth}:${list.clientHeight}:${list.scrollHeight}`;
    if (metrics !== entry.metrics) { entry.metrics = metrics; entry.quietUntil = now + 250; }
    App.setMessagesScrollBottom();
    if (now >= entry.quietUntil || now >= entry.limit) {
      App.cancelRoomEntryScroll();
      App.chatScrollFollowing = !!App.autoScrollEnabled;
      return;
    }
    // Resize, newly mounted rows and media loads schedule their own frame.
    // A quiet room needs one deadline check instead of polling every frame.
    clearTimeout(entry.settleTimer);
    entry.settleTimer = setTimeout(App.scheduleRoomEntryScroll, Math.max(1, Math.min(entry.quietUntil, entry.limit) - now));
  });
};
App.touchRoomEntryScroll = function (seq) {
  const entry = App.roomEntryScroll;
  if (!entry || entry.seq !== seq) return;
  if (entry.ready) entry.quietUntil = Date.now() + 250;
  App.scheduleRoomEntryScroll();
};
App.finishRoomEntryScroll = function (seq) {
  const entry = App.roomEntryScroll;
  if (!entry || entry.seq !== seq) return;
  entry.ready = true;
  entry.quietUntil = Date.now() + 250;
  entry.limit = Date.now() + 2500;
  App.setMessagesScrollBottom();
  App.scheduleRoomEntryScroll();
};
// Public layout hook for normal, activity, call and time-display companions.
// Following persists across hidden/revealed views and asynchronous media sizes;
// deliberately reading history keeps a visible message anchored instead.
App.syncChatScrollAfterLayout = function () {
  if (App.chatScrollLayoutRaf) return;
  App.chatScrollLayoutRaf = requestAnimationFrame(() => {
    App.chatScrollLayoutRaf = 0;
    const list = App.messagesEl;
    if (App.roomEntryScroll) { App.scheduleRoomEntryScroll(); return; }
    if (!App.currentRoomId || App.isAutoScrollSuspended() || !list?.clientHeight || !list.clientWidth || App.msgLoadingOlder || App.msgLoadingNewer || App.bulkLoading) return;
    if (App.chatScrollFollowing && !App.chatScrollUserReading && App.canAutoScrollInCurrentRoom()) {
      App.setMessagesScrollBottom();
    } else if (App.chatScrollReadingAnchor && !App.chatTouchScrolling) {
      App.restoreMessageWindowAnchor(App.chatScrollReadingAnchor);
    }
    rememberScrollMetrics(list);
  });
};
App.clearLiveUnreadForCurrentRoom = function () {
  if (App.isNearBottom(220)) {
    const activeId = App.sanitizeRoomCode(App.currentRoomId);
    if (activeId) App.scheduleLastSeenBump(activeId);
  }
};
App.scheduleStickyBottomFrame = function () {
  if (App.stickyBottomPinRaf) return;
  App.stickyBottomPinRaf = requestAnimationFrame(() => {
    App.stickyBottomPinRaf = 0;
    if (!App.canAutoScrollInCurrentRoom()) return;
    if (!App.chatScrollFollowing || App.chatScrollUserReading) return;
    App.setMessagesScrollBottom();
    App.clearLiveUnreadForCurrentRoom();
    App.syncChatScrollAfterLayout();
  });
};
App.forceScrollToBottomFor = function (durationMs = 900, {
  reason = ""
} = {}) {
  if (!App.canAutoScrollInCurrentRoom()) return;
  App.chatScrollFollowing = true;
  App.chatScrollUserReading = false;
  App.chatScrollReadingAnchor = null;
  const dur = Math.max(80, Number(durationMs) || 900);
  App.stickyBottomPinUntil = Math.max(App.stickyBottomPinUntil || 0, Date.now() + dur);
  App.setMessagesScrollBottom();
  App.clearLiveUnreadForCurrentRoom();
  App.scheduleStickyBottomFrame();
  window.setTimeout(() => {
    if (!App.canAutoScrollInCurrentRoom()) return;
    if (Date.now() <= (App.stickyBottomPinUntil || 0)) {
      App.setMessagesScrollBottom();
      App.clearLiveUnreadForCurrentRoom();
    }
  }, 60);
  window.setTimeout(() => {
    if (!App.canAutoScrollInCurrentRoom()) return;
    if (Date.now() <= (App.stickyBottomPinUntil || 0)) {
      App.setMessagesScrollBottom();
      App.clearLiveUnreadForCurrentRoom();
    }
  }, 180);
};
App.snapScrollToBottom = function () {
  App.forceScrollToBottomFor(220, {
    reason: "snap"
  });
};
App.keepBottomPinnedOnMedia = function (el) {
  if (!el) return;
  const roomId = App.currentRoomId;
  const cb = () => {
    if (App.currentRoomId !== roomId || !el.isConnected) return;
    App.syncChatScrollAfterLayout({ reason: "media-load" });
  };
  try {
    el.addEventListener("load", cb, {
      once: true
    });
    el.addEventListener("loadedmetadata", cb, {
      once: true
    });
    el.addEventListener("canplay", cb, {
      once: true
    });
  } catch {}
};
App.smoothScrollToBottom = function () {
  App.forceScrollToBottomFor(900, {
    reason: "smooth"
  });
};

App.register("chat/message-history", function initializeFeature() {
App.chatScrollFollowing = false;
App.chatScrollUserReading = false;
App.chatScrollReadingAnchor = null;
App.chatScrollLayoutRaf = 0;
App.chatScrollLastMetrics = null;
const scrollHost = App.messagesEl;
if (scrollHost) {
  function beginHistoryGesture() {
    App.historyGesture = (App.historyGesture || 0) + 1;
    App.historyEdgeConsumed = false;
    App.historyEdgeRetryCount = 0;
    clearTimeout(App.historyEdgeRetryTimer);
    App.historyEdgeRetryTimer = null;
  }
  let touchOrigin = null, touchSettle = 0;
  scrollHost.addEventListener("touchstart", event => { const touch = event.touches[0]; touchOrigin = touch ? { x: touch.clientX, y: touch.clientY, lastY: touch.clientY, vertical: false } : null; }, { passive: true });
  scrollHost.addEventListener("touchmove", event => {
    const touch = event.touches[0];
    if (!touchOrigin || !touch || event.touches.length !== 1) return;
    const dy = touch.clientY - touchOrigin.y;
    const dx = touch.clientX - touchOrigin.x;
    if (!touchOrigin.vertical && (Math.abs(dy) < 8 || Math.abs(dy) <= Math.abs(dx) * 1.3)) return;
    if (!touchOrigin.vertical) beginHistoryGesture();
    touchOrigin.vertical = true;
    App.chatTouchScrolling = true;
    if (touch.clientY !== touchOrigin.lastY) App.historyInputDirection = touch.clientY > touchOrigin.lastY ? "older" : "newer";
    if (touch.clientY > touchOrigin.lastY + 1) App.stopChatBottomFollowing();
    touchOrigin.lastY = touch.clientY;
    resumeManualHistory();
  }, { passive: true });
  function finishTouchScroll() {
    if (touchOrigin?.vertical || !App.chatTouchScrolling) return;
    clearTimeout(touchSettle);
    App.chatTouchScrolling = false;
    App.captureChatReadingAnchor();
  }
  function waitForTouchSettle() {
    clearTimeout(touchSettle);
    // Older WebViews lack scrollend. Count from the latest actual scroll
    // event, so a long decelerating fling keeps ownership of the viewport.
    touchSettle = setTimeout(finishTouchScroll, 140);
  }
  function endTouch() {
    touchOrigin = null;
    if (App.chatTouchScrolling) waitForTouchSettle();
  }
  scrollHost.addEventListener("touchend", endTouch, { passive: true });
  scrollHost.addEventListener("touchcancel", endTouch, { passive: true });
  scrollHost.addEventListener("scrollend", finishTouchScroll, { passive: true });
  scrollHost.addEventListener("pointerdown", event => {
    // Native scrollbar dragging is deliberate navigation, even during a pin.
    const rect = scrollHost.getBoundingClientRect();
    if (event.pointerType === "mouse" && event.clientX >= rect.right - Math.max(12, scrollHost.offsetWidth - scrollHost.clientWidth)) {
      beginHistoryGesture(); App.stopChatBottomFollowing();
    }
  }, { passive: true });
  scrollHost.addEventListener("scroll", () => {
    if (App.chatTouchScrolling && !touchOrigin) waitForTouchSettle();
    if (!scrollHost.clientHeight || !scrollHost.clientWidth || !App.currentRoomId || App.bulkLoading) return;
    // Entry pinning and mobile layout clamping can report a small backwards
    // scroll. Genuine wheel/touch/keyboard/scrollbar input already cancels the
    // entry anchor above; do not misclassify our settling frames as reading.
    if (App.roomEntryScroll?.ready) { App.scheduleRoomEntryScroll(); return; }
    const last = App.chatScrollLastMetrics;
    const unchangedLayout = last && last.height === scrollHost.clientHeight && last.width === scrollHost.clientWidth && last.content === scrollHost.scrollHeight;
    const keyboardSettling = document.body.dataset.mobileUi === "1" && Date.now() < (App.composerLayoutUntil || 0);
    // A native fling, held arrow, or accessibility scroll can outlive the
    // last touchmove by seconds. Never restore an old anchor on pure scroll.
    if (!keyboardSettling && unchangedLayout && scrollHost.scrollTop < last.top - 1) App.stopChatBottomFollowing();
    if (!keyboardSettling && unchangedLayout && Math.abs(scrollHost.scrollTop - last.top) > 1) App.historyInputDirection = scrollHost.scrollTop < last.top ? "older" : "newer";
    if (!App.msgHasNewerHistory && App.isNearBottom(2) && !App.isAutoScrollSuspended() && (!App.chatScrollUserReading || unchangedLayout)) {
      App.chatScrollFollowing = true;
      App.chatScrollUserReading = false;
      App.chatScrollReadingAnchor = null;
    } else if (!App.chatScrollFollowing && (App.chatTouchScrolling || unchangedLayout && !keyboardSettling)) App.captureChatReadingAnchor();
    if (!unchangedLayout || keyboardSettling) App.syncChatScrollAfterLayout({ reason: "scroll-layout-change" });
    rememberScrollMetrics(scrollHost);
    App.maybeLoadOlderMessages();
  }, { passive: true });
  const composerInput = App.$("msg-input");
  const preserveTypingPosition = () => {
    App.composerLayoutUntil = Date.now() + 600;
    App.suppressHistoryAutoLoadUntil = App.composerLayoutUntil;
    if (!App.chatScrollFollowing && !App.chatScrollReadingAnchor) App.captureChatReadingAnchor();
    App.syncChatScrollAfterLayout({ reason: "composer-input" });
  };
  composerInput?.addEventListener("beforeinput", preserveTypingPosition);
  composerInput?.addEventListener("input", preserveTypingPosition);
  composerInput?.addEventListener("focus", preserveTypingPosition);
  const resumeManualHistory = () => {
    App.composerLayoutUntil = 0;
    App.suppressHistoryAutoLoadUntil = 0;
    // Wheel/touch at scrollTop=0 does not produce a scroll event. This also
    // retries a page after initial loading/keyboard layout has settled.
    App.maybeLoadOlderMessages();
  };
  let lastWheel = -Infinity, wheelDirection = 0;
  scrollHost.addEventListener("wheel", event => {
    if (!event.deltaY) return;
    // Group by input timestamps, independent of delays on the render thread.
    const now = event.timeStamp, direction = Math.sign(event.deltaY);
    if (direction < 0) App.stopChatBottomFollowing();
    App.historyInputDirection = direction < 0 ? "older" : "newer";
    if (now - lastWheel > 220 || direction !== wheelDirection) beginHistoryGesture();
    lastWheel = now; wheelDirection = direction;
    resumeManualHistory();
  }, { passive:true });
  document.addEventListener("keydown", event => {
    if (event.target?.closest?.("input,textarea,[contenteditable='true']")) return;
    if (event.target !== document.body && !scrollHost.contains(event.target)) return;
    if (["ArrowUp", "PageUp", "Home", "ArrowDown", "PageDown", "End", " "].includes(event.key)) {
      App.historyInputDirection = ["ArrowUp", "PageUp", "Home"].includes(event.key) || event.key === " " && event.shiftKey ? "older" : "newer";
      if (App.historyInputDirection === "older") App.stopChatBottomFollowing();
      if (!event.repeat) beginHistoryGesture();
      resumeManualHistory();
    }
  }, { passive:true });
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => App.syncChatScrollAfterLayout({ reason: "chat-resize" }));
    for (const node of [scrollHost, App.messagesListEl, document.querySelector(".composer"), document.querySelector(".chat-main")]) if (node) observer.observe(node);
  }
  scrollHost.addEventListener("load", () => App.syncChatScrollAfterLayout({ reason: "loaded-media" }), true);
  window.addEventListener("resize", () => App.syncChatScrollAfterLayout({ reason: "viewport" }), { passive: true });
  window.visualViewport?.addEventListener("resize", () => App.syncChatScrollAfterLayout({ reason: "visual-viewport" }), { passive: true });
}
App.scrollQueued = false;
App.bulkLoading = false;
App.bulkMsgFrag = null;
App.bulkMsgFlushRaf = 0;
App.MSG_LIVE_TAIL = 50;
App.MSG_PAGE_SIZE = 50;
// Constant DOM/media/listener residency even after hours of conversation or
// scrolling through a room with many thousands of messages.
App.MSG_WINDOW_LIMIT = 150;
App.msgLoadingNewer = false;
App.msgHasNewerHistory = false;
App.FIREBASE_PUSH_KEY_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
App.msgHistoryRoomId = null;
App.msgOldestKey = null;
App.msgLoadingOlder = false;
App.msgAllHistoryLoaded = false;
App.msgPrefetchLeft = 0;
});
})(globalThis.ChatApp);
