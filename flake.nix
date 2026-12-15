{
  description = "tsnc and tsm development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in {
      devShells = forAll (pkgs:
        let
          llvm = pkgs.llvmPackages_23;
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
            LLVM_DIR = "${llvm.llvm.dev}/lib/cmake/llvm";
          };
        });
    };
}
