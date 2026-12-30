# esptool 5 (`esptool5` on PATH), for the ESP32-P4: nixpkgs' esptool 4.8.1 never syncs
# with a P4 rev 3.x ROM over its CH343 ("Serial data stream stopped" at Connecting,
# measured on rig-4's p4-c/p4-d; 5.6 connects and flashes). Shipped as `esptool5`
# only, beside the default esptool, so the C6 fleet keeps the flasher it is proven on.
# Used by the rig image (container.nix: hitl-flash picks it for chip esp32p4) and the
# Mac benches (hitl-darwin.nix: mac_dut.py picks it for chip esp32p4).
#
# `p` is a nixpkgs that permits python-ecdsa (esptool's dependency, flagged insecure).
{ p }:
let
  espPylib = p.python3Packages.buildPythonPackage rec {
    pname = "esp_pylib";
    version = "1.2.0";
    format = "wheel";
    src = p.fetchPypi {
      inherit pname version format;
      dist = "py3";
      python = "py3";
      hash = "sha256-WB/THrINtLgFGf6IPq6s9bPGosC3zONTp9Mmrny9T18=";
    };
    dependencies = with p.python3Packages; [ rich click rich-click pyserial websockets ];
    doCheck = false;
  };
  esptool5Pkg = p.python3Packages.buildPythonApplication rec {
    pname = "esptool";
    version = "5.6.0";
    pyproject = true;
    src = p.fetchPypi {
      inherit pname version;
      hash = "sha256-hscknpzDqCTgMu3puiCrrQV6LEniMUGMxPArF3uzb0I=";
    };
    build-system = with p.python3Packages; [ setuptools ];
    dependencies = with p.python3Packages; [
      bitstring
      cryptography
      ecdsa
      intelhex
      pyserial
      pyyaml
      reedsolo
      click
      rich-click
      espPylib
    ];
    pythonRelaxDeps = true;
    doCheck = false;
    pythonImportsCheck = [ "esptool" ];
    # 5.x also installs esptool.py/espefuse.py/espsecure.py shims into bin/, which is
    # sys.path[0] for the wrapped entry points, so `import esptool` found the shim.
    postFixup = "rm -f $out/bin/*.py $out/bin/.*.py-wrapped";
  };
in
p.runCommand "esptool5" { } ''
  mkdir -p $out/bin
  ln -s ${esptool5Pkg}/bin/esptool $out/bin/esptool5
''
