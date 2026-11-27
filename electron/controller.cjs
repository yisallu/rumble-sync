"use strict";

if (process.platform === "win32") {
  module.exports = require("./xinput.cjs");
} else if (process.platform === "linux") {
  module.exports = require("./evdev.cjs");
} else {
  module.exports = {
    pollShoulderChord() {
      return false;
    },
    setLevels() {
      return false;
    },
    stop() {},
    status() {
      return {
        available: false,
        controllerIndex: -1,
        backend: "none",
        label: "",
        dllName: "",
        permission: "ok",
        helper: false,
      };
    },
  };
}
