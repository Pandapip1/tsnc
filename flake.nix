{
  description = "tsnc and tsm development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      llvmFor = pkgs:
        (pkgs.llvmPackages_23.libllvm.override {
          devExtraCmakeFlags = [ (pkgs.lib.cmakeFeature "LLVM_TARGETS_TO_BUILD" "X86;AArch64") ];
        }).overrideAttrs (old: {
          patches = old.patches ++ [ ./nix/llvm/coro-frame-maps.patch ];
        });
    in {
      packages = forAll (pkgs: {
        llvm = llvmFor pkgs;
      });

      devShells = forAll (pkgs:
        let
          llvm = llvmFor pkgs;
        in {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_latest
              pkgs.libuv
              pkgs.cmake
              pkgs.libffi
              pkgs.libxml2
              pkgs.zlib
            ];
            LLVM_DIR = "${llvm.dev}/lib/cmake/llvm";
          };
        });
    };
}
