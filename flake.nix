{
  description = "tsnc and tsm development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      shell = pkgs: pkgs.mkShell {
        TSNC_UNWRAPPED_CLANG_BIN = "${pkgs.llvmPackages_23.clang-unwrapped}/bin";
        packages = [
          pkgs.nodejs_latest
          pkgs.llvmPackages_23.llvm
          pkgs.llvmPackages_23.clang
        ];
      };
      linux = nixpkgs.legacyPackages.x86_64-linux;
      mingw = linux.pkgsCross.mingw-msvcrt-x86_64;
      freebsd = linux.pkgsCross.x86_64-freebsd;
      netbsd = linux.pkgsCross.x86_64-netbsd;
      openbsd = linux.pkgsCross.x86_64-openbsd;
      wasi = linux.pkgsCross.wasi32;
      armNone = linux.pkgsCross.arm-embedded;
      mingwSysroot = linux.runCommand "x86_64-w64-windows-gnu-sysroot" { } ''
        mkdir -p $out/include $out/lib
        for d in ${mingw.windows.mingw_w64.dev}/include ${mingw.windows.mcfgthreads}/include; do
          if [ -d $d ]; then cp -rsn $d/. $out/include/; fi
        done
        for d in ${mingw.windows.mingw_w64}/lib ${mingw.windows.mcfgthreads}/lib ${mingw.stdenv.cc.cc}/lib ${mingw.stdenv.cc.cc}/x86_64-w64-mingw32/lib ${mingw.stdenv.cc.cc.lib}/x86_64-w64-mingw32/lib; do
          if [ -d $d ]; then cp -rsn $d/. $out/lib/; fi
        done
      '';
      wasiSysroot = linux.runCommand "wasm32-wasip1-sysroot" { } ''
        mkdir -p $out/lib/wasm32-wasip1 $out/include
        cp -rsn ${wasi.llvmPackages.libcxx}/lib/. $out/lib/wasm32-wasip1/
      '';
    in {
      devShells = nixpkgs.lib.recursiveUpdate (forAll (pkgs: { default = shell pkgs; })) {
        x86_64-linux.cross = linux.mkShell {
          inputsFrom = [ (shell linux) ];
          TSNC_MINGW_CC = "${mingw.stdenv.cc}/bin/${mingw.stdenv.cc.targetPrefix}cc";
          TSNC_MINGW_LIB = "${mingw.windows.mcfgthreads}/lib";
          TSNC_MINGW_DLLS = "${mingw.windows.mcfgthreads}/bin";
          TSNC_FREEBSD_CC = "${freebsd.stdenv.cc}/bin/${freebsd.stdenv.cc.targetPrefix}cc";
          TSNC_NETBSD_CC = "${netbsd.stdenv.cc}/bin/${netbsd.stdenv.cc.targetPrefix}cc";
          TSNC_OPENBSD_CC = "${openbsd.stdenv.cc}/bin/${openbsd.stdenv.cc.targetPrefix}cc";
          TSNC_WINE = "${linux.wine64}/bin/wine";
          TSNC_WASI_CC = "${wasi.stdenv.cc}/bin/${wasi.stdenv.cc.targetPrefix}cc";
          TSNC_WASI_CXX = "${wasi.stdenv.cc}/bin/${wasi.stdenv.cc.targetPrefix}c++";
          TSNC_WASI_SYSROOT = "${wasiSysroot}";
          TSNC_LLD_BIN = "${linux.lld}/bin";
          TSNC_WASMTIME = "${linux.wasmtime}/bin/wasmtime";
          TSNC_ARM_NONE_CC = "${armNone.stdenv.cc}/bin/${armNone.stdenv.cc.targetPrefix}cc";
          TSNC_CROSS_CLANG_BIN = "${linux.llvmPackages_23.clang-unwrapped}/bin";
          TSNC_MINGW_BINUTILS_BIN = "${mingw.stdenv.cc.bintools.bintools}/bin";
          TSNC_MINGW_SYSROOT = "${mingwSysroot}";
        };
      };
    };
}
