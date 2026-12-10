(function () {
  "use strict";

  function report(message) {
    try {
      fetch("/clientlog", { method: "POST", body: String(message) });
    } catch (e) {}
  }

  window.addEventListener("error", function (e) {
    report("error: " + (e.message || e.error) + " @ " + (e.filename || "") + ":" + (e.lineno || 0));
  });
  window.addEventListener("unhandledrejection", function (e) {
    report("rejection: " + ((e.reason && (e.reason.message || e.reason)) || "unknown"));
  });

  var dot = document.getElementById("dot");
  var toastEl = document.getElementById("toast");
  var toastTimer = null;

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove("show");
    }, 2600);
  }

  var fontSize = 13;
  var term = new Terminal({
    cursorBlink: true,
    cursorStyle: "bar",
    fontSize: fontSize,
    fontFamily: '"Droid Sans Mono", "Noto Sans Mono", "DejaVu Sans Mono", monospace',
    lineHeight: 1.15,
    scrollback: 5000,
    allowTransparency: false,
    theme: {
      background: "#0f1117",
      foreground: "#d7dce5",
      cursor: "#7dd3fc",
      cursorAccent: "#0f1117",
      selectionBackground: "#334155",
      black: "#1f2430",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#fbbf24",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#e2e8f0",
      brightBlack: "#64748b",
      brightRed: "#fca5a5",
      brightGreen: "#86efac",
      brightYellow: "#fde68a",
      brightBlue: "#93c5fd",
      brightMagenta: "#d8b4fe",
      brightCyan: "#67e8f9",
      brightWhite: "#f8fafc"
    }
  });

  var fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(document.getElementById("term"));

  var guestState = "stopped";

  function doFit() {
    try {
      fit.fit();
    } catch (e) {}
  }

  function updateDot() {
    dot.className = "dot " + (guestState === "running" ? "running" : guestState === "starting" ? "starting" : "stopped");
    dot.title = guestState;
  }

  function currentSize() {
    return { cols: term.cols, rows: term.rows };
  }

  // The guest console is resized live to match the terminal, so font changes,
  // rotation and the keyboard reach full-screen programs without a restart.
  var sizeSent = ""; // terminal size of the last /resize request
  var sizeAck = ""; // guest size the server reported back for it
  var sizeBusy = false;

  function syncSize() {
    if (sizeBusy || guestState !== "running" || document.hidden) return;
    var s = currentSize();
    var key = s.cols + "x" + s.rows;
    if (key === sizeSent) return;
    sizeSent = key;
    sizeBusy = true;
    fetch("/resize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(s)
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        sizeAck = j.cols + "x" + j.rows;
      })
      .catch(function () {
        sizeSent = "";
      })
      .then(function () {
        sizeBusy = false;
      });
  }

  // ---- output stream -------------------------------------------------
  var stream = null;

  function connect() {
    if (stream) stream.close();
    stream = new EventSource("/stream");
    stream.onmessage = function (ev) {
      var raw = atob(ev.data);
      var bytes = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      term.write(bytes);
    };
    stream.onopen = function () {
      if (guestState === "stopped") pollStatus();
    };
  }

  // ---- input ---------------------------------------------------------
  var pending = "";
  var sending = false;

  function flush() {
    if (sending || !pending) return;
    var data = pending;
    pending = "";
    sending = true;
    fetch("/input", { method: "POST", body: data }).then(
      function () {
        sending = false;
        flush();
      },
      function () {
        sending = false;
        setTimeout(flush, 250);
      }
    );
  }

  function send(text) {
    if (!text) return;
    pending += text;
    flush();
  }

  // ---- modifiers -----------------------------------------------------
  var ctrl = false;
  var alt = false;
  var ctrlBtn = document.getElementById("btn-ctrl");
  var altBtn = document.getElementById("btn-alt");

  function syncMods() {
    ctrlBtn.classList.toggle("on", ctrl);
    altBtn.classList.toggle("on", alt);
  }

  term.onData(function (d) {
    if (ctrl && d.length === 1) {
      var ch = d.toUpperCase().charCodeAt(0);
      if (d === " ") d = "\x00";
      else if (d === "?") d = "\x7f";
      else if (ch >= 64 && ch < 128) d = String.fromCharCode(ch - 64);
      ctrl = false;
      syncMods();
    }
    if (alt && d.length) {
      d = "\x1b" + d;
      alt = false;
      syncMods();
    }
    send(d);
  });

  ctrlBtn.addEventListener("click", function () {
    ctrl = !ctrl;
    alt = false;
    syncMods();
    term.focus();
  });

  altBtn.addEventListener("click", function () {
    alt = !alt;
    ctrl = false;
    syncMods();
    term.focus();
  });

  var seqs = {
    esc: "\x1b",
    tab: "\t",
    up: "\x1b[A",
    down: "\x1b[B",
    left: "\x1b[D",
    right: "\x1b[C"
  };

  Array.prototype.forEach.call(document.querySelectorAll("[data-key]"), function (btn) {
    btn.addEventListener("click", function () {
      send(seqs[btn.getAttribute("data-key")] || "");
      term.focus();
    });
  });

  // ---- lifecycle -----------------------------------------------------
  function pollStatus() {
    fetch("/status")
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        guestState = j.state;
        updateDot();
        var size = j.cols + "x" + j.rows;
        if (!sizeBusy && size !== sizeAck) {
          // the guest came up with a size this page did not ask for
          sizeSent = "";
          sizeAck = size;
        }
        syncSize();
      })
      .catch(function () {
        guestState = "stopped";
        updateDot();
      });
  }

  function start() {
    fetch("/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentSize())
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        guestState = j.state;
        updateDot();
        syncSize();
      })
      .catch(function () {
        setTimeout(start, 1000);
      });
  }

  document.getElementById("btn-restart").addEventListener("click", function () {
    if (!window.confirm("Restart the guest? Unsaved work inside the VM will be lost.")) return;
    doFit();
    var s = currentSize();
    term.reset();
    fetch("/restart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(s)
    }).catch(function () {});
  });

  function setFontSize(next) {
    fontSize = Math.max(8, Math.min(24, next));
    term.setOption("fontSize", fontSize);
    doFit();
    syncSize();
    toast("Text size " + fontSize + "px");
  }

  document.getElementById("btn-smaller").addEventListener("click", function () {
    setFontSize(fontSize - 1);
  });
  document.getElementById("btn-larger").addEventListener("click", function () {
    setFontSize(fontSize + 1);
  });

  function manualPaste() {
    var text = window.prompt("Paste text");
    if (text) send(text);
  }

  document.getElementById("btn-paste").addEventListener("click", function () {
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(function (text) {
        if (text) send(text);
      }, manualPaste);
    } else {
      manualPaste();
    }
  });

  // ---- copy -----------------------------------------------------------
  var copySheet = document.getElementById("copy");
  var textView = document.getElementById("textview");
  var textArea = document.getElementById("textview-area");

  function bufferText() {
    var buf = term.buffer.active;
    var lines = [];
    for (var i = 0; i < buf.length; i++) {
      var line = buf.getLine(i);
      lines.push(line ? line.translateToString(true) : "");
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join("\n");
  }

  function tailText(maxLines) {
    var lines = bufferText().split("\n");
    if (lines.length > maxLines) lines = lines.slice(lines.length - maxLines);
    return lines.join("\n");
  }

  function writeClipboard(text) {
    if (!text) {
      toast("Nothing to copy");
      return;
    }
    // execCommand must run inside the tap gesture; the async clipboard API
    // is only a fallback because old WebViews often reject it.
    var scratch = document.createElement("textarea");
    scratch.value = text;
    scratch.setAttribute("readonly", "");
    scratch.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
    document.body.appendChild(scratch);
    scratch.select();
    scratch.setSelectionRange(0, text.length);
    var ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {}
    document.body.removeChild(scratch);
    if (ok) {
      toast("Copied " + text.length + " chars");
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast("Copied " + text.length + " chars");
      }, function () {
        toast("Copy failed");
      });
    } else {
      toast("Copy failed");
    }
  }

  function closeCopy() {
    copySheet.hidden = true;
  }

  function openCopy() {
    try {
      term.blur();
    } catch (e) {}
    copySheet.hidden = false;
  }

  document.getElementById("btn-copy").addEventListener("click", openCopy);
  document.getElementById("copy-cancel").addEventListener("click", closeCopy);
  document.getElementById("copy-all").addEventListener("click", function () {
    closeCopy();
    writeClipboard(bufferText());
  });
  document.getElementById("copy-paste").addEventListener("click", function () {
    closeCopy();
    document.getElementById("btn-paste").click();
  });
  document.getElementById("copy-pick").addEventListener("click", function () {
    closeCopy();
    textArea.value = tailText(1500);
    if (!textArea.value) {
      toast("Nothing to copy");
      return;
    }
    textView.hidden = false;
    textArea.scrollTop = textArea.scrollHeight;
  });
  document.getElementById("textview-close").addEventListener("click", function () {
    textView.hidden = true;
  });
  document.getElementById("textview-copy").addEventListener("click", function () {
    textArea.select();
    textArea.setSelectionRange(0, textArea.value.length);
    writeClipboard(textArea.value);
  });

  // Long-press anywhere on the terminal opens the copy menu. xterm draws to a
  // canvas, so the WebView has no native selection or copy action there.
  var screenEl = document.getElementById("screen");
  var pressTimer = null;
  var pressX = 0;
  var pressY = 0;
  var pressFired = false;

  function cancelPress() {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  screenEl.addEventListener("touchstart", function (e) {
    pressFired = false;
    if (e.touches.length !== 1) {
      cancelPress();
      return;
    }
    pressX = e.touches[0].clientX;
    pressY = e.touches[0].clientY;
    cancelPress();
    pressTimer = setTimeout(function () {
      pressTimer = null;
      pressFired = true;
      openCopy();
    }, 480);
  }, { passive: true, capture: true });

  screenEl.addEventListener("touchmove", function (e) {
    if (!pressTimer) return;
    var t = e.touches[0];
    if (!t || Math.abs(t.clientX - pressX) > 12 || Math.abs(t.clientY - pressY) > 12) {
      cancelPress();
    }
  }, { passive: true, capture: true });

  screenEl.addEventListener("touchend", function (e) {
    cancelPress();
    if (pressFired) {
      pressFired = false;
      e.preventDefault();
    }
  }, { passive: false, capture: true });

  screenEl.addEventListener("touchcancel", function () {
    cancelPress();
    pressFired = false;
  }, { passive: true, capture: true });

  screenEl.addEventListener("contextmenu", function (e) {
    e.preventDefault();
    openCopy();
  });

  // ---- port forwarding -----------------------------------------------
  var portsPanel = document.getElementById("ports");
  var portsList = document.getElementById("ports-list");
  var portsForm = document.getElementById("ports-form");
  var portsHost = document.getElementById("ports-host");
  var portsGuest = document.getElementById("ports-guest");
  var portsLan = document.getElementById("ports-lan");

  function renderForwards(list) {
    portsList.textContent = "";
    if (!list.length) {
      var empty = document.createElement("li");
      empty.className = "empty";
      empty.textContent = "No mappings yet";
      portsList.appendChild(empty);
      return;
    }
    list.forEach(function (f) {
      var li = document.createElement("li");
      var label = document.createElement("span");
      label.textContent = (f.lan ? "0.0.0.0:" : "127.0.0.1:") + f.host + " \u2192 guest " + f.guest;
      var lan = document.createElement("button");
      lan.type = "button";
      lan.className = "tbtn";
      lan.textContent = f.lan ? "LAN" : "Local";
      lan.title = f.lan ? "Reachable from the local network" : "Only on this phone";
      lan.addEventListener("click", function () {
        changeForward({ action: "lan", host: f.host, lan: !f.lan });
      });
      var del = document.createElement("button");
      del.type = "button";
      del.textContent = "Remove";
      del.addEventListener("click", function () {
        changeForward({ action: "remove", host: f.host });
      });
      li.appendChild(label);
      li.appendChild(lan);
      li.appendChild(del);
      portsList.appendChild(li);
    });
  }

  function loadForwards() {
    fetch("/forwards")
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (j && j.forwards) renderForwards(j.forwards);
      })
      .catch(function () {});
  }

  function changeForward(body) {
    if (guestState === "running" && !window.confirm("Restart the guest to apply this? Unsaved work inside the VM will be lost.")) {
      return;
    }
    fetch("/forwards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (!j.ok) {
          toast(j.error || "Could not change the mapping");
          return;
        }
        renderForwards(j.forwards);
        if (j.restarted) {
          term.reset();
          doFit();
          toast("Guest restarted with the new mapping");
        }
      })
      .catch(function () {
        toast("Could not change the mapping");
      });
  }

  var proxyInput = document.getElementById("proxy-url");

  function showProxy(j) {
    if (!j || !j.ok) return;
    proxyInput.value = j.proxy || "";
    proxyInput.placeholder = j.detected || "http://192.168.1.2:8080";
  }

  function loadProxy() {
    fetch("/proxy")
      .then(function (r) {
        return r.json();
      })
      .then(showProxy)
      .catch(function () {});
  }

  // Called by the app whenever the phone's Wi-Fi proxy changes.
  window.setSystemProxy = function (value) {
    fetch("/system-proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proxy: value })
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (!j || !j.ok) return;
        if (document.activeElement !== proxyInput) showProxy(j);
        if (j.applied) toast("Proxy updated from Wi-Fi");
      })
      .catch(function () {});
  };

  document.getElementById("proxy-save").addEventListener("click", function () {
    fetch("/proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proxy: proxyInput.value.trim() })
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (!j.ok) {
          toast(j.error || "Could not save the proxy");
          return;
        }
        showProxy(j);
        toast(j.auto ? "Following the Wi-Fi proxy" : j.applied ? "Proxy sent to the guest" : "Proxy saved");
      })
      .catch(function () {
        toast("Could not save the proxy");
      });
  });

  document.getElementById("btn-ports").addEventListener("click", function () {
    portsPanel.hidden = !portsPanel.hidden;
    if (!portsPanel.hidden) {
      loadForwards();
      loadProxy();
      portsHost.focus();
    }
  });

  document.getElementById("ports-close").addEventListener("click", function () {
    portsPanel.hidden = true;
    term.focus();
  });

  portsForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var host = parseInt(portsHost.value, 10);
    var guestPort = parseInt(portsGuest.value, 10);
    if (!(host >= 1 && host <= 65535) || !(guestPort >= 1 && guestPort <= 65535)) {
      toast("Ports must be 1-65535");
      return;
    }
    changeForward({ action: "add", host: host, guest: guestPort, lan: portsLan.checked });
    portsHost.value = "";
    portsGuest.value = "";
    portsLan.checked = false;
  });

  var resizeTimer = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      doFit();
      syncSize();
    }, 200);
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
      doFit();
      pollStatus();
    }
  });

  connect();
  doFit();
  loadForwards();
  term.focus();
  setTimeout(function () {
    doFit();
    start();
  }, 200);
  setInterval(pollStatus, 3000);
})();
