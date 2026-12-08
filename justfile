import 'just/nix.just'
import 'just/udeps.just'
import 'just/deny.just'
import 'just/audit.just'
import 'just/codecov.just'
import 'just/editorconfig.just'
import 'just/typos.just'
import 'just/lychee.just'
import 'just/git.just'
import 'just/github.just'
import 'just/release.just'
mod server 'apps/server'
mod web 'apps/web'

# List all commands
default:
    @just --list

# Run every check before pushing
[group('ci')]
ci:
    @just nix-lint
    @just udeps
    @just deny
    @just audit
    @just editorconfig
    @just typos
    @just links
    @just workflows
    @just server::ci
    @just web::ci

# Open an HTML report from the last coverage run (run `just coverage` first)
[group('dev')]
coverage-report:
    cargo llvm-cov report --html --open

# Format the Nix sources in place
[group('dev')]
fmt-nix:
    nixfmt flake.nix nix/package.nix nix/module.nix nix/hm-module.nix
