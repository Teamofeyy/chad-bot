{
  description = "Runtime for chad-bot on Debian";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs = { nixpkgs, ... }: {
    packages.x86_64-linux.default =
      let
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
      in
      pkgs.buildEnv {
        name = "chad-bot-host";
        paths = with pkgs; [ docker curl apparmor-parser kmod ];
        pathsToLink = [ "/bin" ];
      };
  };
}
