(function () {
  if (window === window.top) return;

  var isBgMuted = false;
  var savedMuted = new WeakMap();
  var savedVolume = new WeakMap();
  var trackedElements = new Set();
  var trackedContexts = new Set();
  var suspendedContexts = new WeakSet();
  var watchedFrames = new WeakSet();
  var observer = null;

  var mutedDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted");
  var volumeDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
  var origPlay = HTMLMediaElement.prototype.play;

  function setNativeMuted(el, val) {
    if (mutedDesc && mutedDesc.set) {
      mutedDesc.set.call(el, val);
    } else {
      el.muted = val;
    }
  }

  function getNativeMuted(el) {
    if (mutedDesc && mutedDesc.get) {
      return Boolean(mutedDesc.get.call(el));
    }
    return Boolean(el.muted);
  }

  function setNativeVolume(el, val) {
    if (volumeDesc && volumeDesc.set) {
      volumeDesc.set.call(el, val);
    } else {
      el.volume = val;
    }
  }

  function getNativeVolume(el) {
    if (volumeDesc && volumeDesc.get) {
      return volumeDesc.get.call(el);
    }
    return el.volume;
  }

  if (mutedDesc && mutedDesc.get && mutedDesc.set && mutedDesc.configurable) {
    Object.defineProperty(HTMLMediaElement.prototype, "muted", {
      configurable: true,
      enumerable: mutedDesc.enumerable,
      get: function () {
        if (isBgMuted && !window.__isGraveyard && savedMuted.has(this)) {
          return savedMuted.get(this);
        }
        return mutedDesc.get.call(this);
      },
      set: function (val) {
        if (isBgMuted && !window.__isGraveyard) {
          savedMuted.set(this, Boolean(val));
          trackedElements.add(this);
          mutedDesc.set.call(this, true);
          return;
        }
        mutedDesc.set.call(this, val);
      },
    });
  }

  if (volumeDesc && volumeDesc.get && volumeDesc.set && volumeDesc.configurable) {
    Object.defineProperty(HTMLMediaElement.prototype, "volume", {
      configurable: true,
      enumerable: volumeDesc.enumerable,
      get: function () {
        if (isBgMuted && !window.__isGraveyard && savedVolume.has(this)) {
          return savedVolume.get(this);
        }
        return volumeDesc.get.call(this);
      },
      set: function (val) {
        if (isBgMuted && !window.__isGraveyard) {
          savedVolume.set(this, val);
          trackedElements.add(this);
          volumeDesc.set.call(this, 0);
          return;
        }
        volumeDesc.set.call(this, val);
      },
    });
  }

  function applyMute(el) {
    if (!el || (el.tagName !== "VIDEO" && el.tagName !== "AUDIO")) return;
    if (!savedMuted.has(el)) {
      savedMuted.set(el, getNativeMuted(el));
    }
    if (!savedVolume.has(el)) {
      savedVolume.set(el, getNativeVolume(el));
    }
    trackedElements.add(el);
    setNativeMuted(el, true);
    setNativeVolume(el, 0);
  }

  function restoreMute(el) {
    if (!el || (el.tagName !== "VIDEO" && el.tagName !== "AUDIO")) return;
    if (savedVolume.has(el)) {
      var previousVolume = savedVolume.get(el);
      savedVolume.delete(el);
      try {
        setNativeVolume(el, previousVolume);
      } catch (_err) {
        // ignore out-of-range volume errors
      }
    }
    if (savedMuted.has(el)) {
      var previousMuted = savedMuted.get(el);
      savedMuted.delete(el);
      setNativeMuted(el, previousMuted);
    }
  }

  HTMLMediaElement.prototype.play = function () {
    if (isBgMuted && !window.__isGraveyard) {
      applyMute(this);
    }
    return origPlay.apply(this, arguments);
  };

  function trackAudioContext(ctx) {
    trackedContexts.add(ctx);
    ctx.addEventListener("statechange", function () {
      if (ctx.state === "closed") {
        trackedContexts.delete(ctx);
        return;
      }
      if (isBgMuted && !window.__isGraveyard && ctx.state === "running") {
        suspendedContexts.add(ctx);
        ctx.suspend().catch(function () {});
      }
    });
    if (isBgMuted && !window.__isGraveyard && ctx.state === "running") {
      suspendedContexts.add(ctx);
      ctx.suspend().catch(function () {});
    }
  }

  function wrapAudioContext(propName) {
    var NativeAC = window[propName];
    if (!NativeAC || NativeAC.__msTabAudioWrapped) return;
    function WrappedAC() {
      var ctx = new (Function.prototype.bind.apply(
        NativeAC,
        [null].concat(Array.prototype.slice.call(arguments))
      ))();
      trackAudioContext(ctx);
      return ctx;
    }
    WrappedAC.prototype = NativeAC.prototype;
    WrappedAC.__msTabAudioWrapped = true;
    try {
      window[propName] = WrappedAC;
    } catch (_err) {
      // ignore if non-writable
    }
  }

  wrapAudioContext("AudioContext");
  wrapAudioContext("webkitAudioContext");

  function suspendAudioContexts() {
    trackedContexts.forEach(function (ctx) {
      if (ctx.state === "closed") {
        trackedContexts.delete(ctx);
        return;
      }
      if (ctx.state === "running") {
        suspendedContexts.add(ctx);
        ctx.suspend().catch(function () {});
      }
    });
  }

  function resumeAudioContexts() {
    trackedContexts.forEach(function (ctx) {
      if (ctx.state === "closed") {
        trackedContexts.delete(ctx);
        return;
      }
      if (suspendedContexts.has(ctx)) {
        suspendedContexts.delete(ctx);
        ctx.resume().catch(function () {});
      }
    });
  }

  function enforceBgMuteOnAll() {
    document.querySelectorAll("video, audio").forEach(applyMute);
    trackedElements.forEach(applyMute);
    suspendAudioContexts();
  }

  function restoreAll() {
    document.querySelectorAll("video, audio").forEach(restoreMute);
    trackedElements.forEach(restoreMute);
    trackedElements.clear();
    resumeAudioContexts();
  }

  function postMuteToFrame(frame, shouldMute) {
    try {
      if (frame && frame.contentWindow) {
        frame.contentWindow.postMessage(
          { type: "MULTISTREAM_TAB_AUDIO", backgroundMuted: shouldMute },
          "*"
        );
      }
    } catch (_err) {
      // ignore cross-origin access errors
    }
  }

  function watchNestedFrame(frame) {
    if (!frame || frame.tagName !== "IFRAME" || watchedFrames.has(frame)) return;
    watchedFrames.add(frame);
    frame.addEventListener("load", function () {
      if (!window.__isGraveyard) {
        postMuteToFrame(frame, isBgMuted);
      }
    });
  }

  function forwardToNestedFrames(shouldMute) {
    document.querySelectorAll("iframe").forEach(function (frame) {
      watchNestedFrame(frame);
      postMuteToFrame(frame, shouldMute);
    });
  }

  function onVolumeChange(e) {
    if (!isBgMuted || window.__isGraveyard) return;
    var target = e.target;
    if (target && (target.tagName === "VIDEO" || target.tagName === "AUDIO")) {
      if (!getNativeMuted(target) || getNativeVolume(target) !== 0) {
        applyMute(target);
      }
    }
  }

  function startObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(function (mutations) {
      if (!isBgMuted || window.__isGraveyard) return;
      mutations.forEach(function (m) {
        m.addedNodes.forEach(function (n) {
          if (n.tagName === "VIDEO" || n.tagName === "AUDIO") applyMute(n);
          if (n.tagName === "IFRAME") {
            watchNestedFrame(n);
            postMuteToFrame(n, isBgMuted);
          }
          if (n.querySelectorAll) {
            n.querySelectorAll("video, audio").forEach(applyMute);
            n.querySelectorAll("iframe").forEach(function (frame) {
              watchNestedFrame(frame);
              postMuteToFrame(frame, isBgMuted);
            });
          }
        });
      });
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function stopObserver() {
    if (!observer) return;
    observer.disconnect();
    observer = null;
  }

  document.addEventListener("volumechange", onVolumeChange, true);

  window.addEventListener("message", function (e) {
    if (!e.data || e.data.type !== "MULTISTREAM_TAB_AUDIO") return;
    if (window.__isGraveyard) return;

    var shouldMute = Boolean(e.data.backgroundMuted);
    forwardToNestedFrames(shouldMute);

    if (shouldMute) {
      isBgMuted = true;
      enforceBgMuteOnAll();
      startObserver();
      return;
    }

    isBgMuted = false;
    stopObserver();
    restoreAll();
  });

  try {
    window.parent.postMessage({ type: "MULTISTREAM_TAB_AUDIO_QUERY" }, "*");
  } catch (_err) {
    // ignore cross-origin postMessage errors during frame teardown
  }
})();
