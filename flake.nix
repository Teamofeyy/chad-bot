{
  description = "Development environment for the DSTU Linguistics Mini App";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/a5cc6f2c37bf518436dc8d1c288ccd0c43c2f4c4";

  outputs = { nixpkgs, ... }: {
    devShells = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (
      system:
      let
        pkgs = import nixpkgs { inherit system; };
      in
      {
        default = pkgs.mkShell {
          packages = with pkgs; [
            cargo
            clippy
            rustc
            rustfmt
            pkg-config
            openssl
            postgresql_17
            postgresql_17.lib
            nodejs_24
            pnpm
            poppler-utils
            libreoffice
          ];
        };
      }
    );
  };
}
