# Writes NOTICES.txt, the licences and notices for everything in u2.jar. Sourced by build.sh after checks.sh.
#
# write_notices <NOTICES.txt> <upstream clone with the patch applied> <directory notices.gradle wrote>
#
# What goes in it comes from the build: the copyright lines and licence headers of the source in upstream's modules,
# and for each external module on `:app:debugRuntimeClasspath`, its POM's licence and the licence and notice files
# in its own artifact. notices/ adds only what neither has: the Apache and MPL texts, the texts of artifacts that ship
# without one, JUnit's source statement and two notes on copied code. Anything it cannot place fails the build: a
# source file under another licence, a module whose licence it does not know or whose licence needs a text it has
# not got, or a file in notices/ for a module that is no longer in the jar.

# notices_normalized <file>: prints the file with each run of whitespace as one space, to compare licence texts.
notices_normalized() {
  tr -s ' \t\r\n' ' ' <"$1" || fail "could not read $1"
}

# notices_find <file> <find arguments...>: writes the NUL-separated, sorted paths find prints to the file.
notices_find() {
  local list=$1 unsorted
  shift
  unsorted=$(mktemp) || fail "could not create a temporary file"
  find "$@" -print0 >"$unsorted" || fail "could not list $1"
  sort -z "$unsorted" >"$list" || fail "could not sort the list of $1"
  rm -f "$unsorted"
}

# notices_licence_id <POM licence name>: prints the SPDX id of a licence name from a POM, or fails.
notices_licence_id() {
  case $1 in
    *Apache*2.0* | *'Apache License, Version 2.0'*) echo Apache-2.0 ;;
    *MIT*) echo MIT ;;
    *'BSD 3-Clause'* | 'New BSD License') echo BSD-3-Clause ;;
    'Eclipse Public License 1.0') echo EPL-1.0 ;;
    'Public domain') echo public-domain ;;
    *) fail "no licence id for '$1': add it to notices_licence_id in notices.sh and check what it requires" ;;
  esac
}

# notices_source <clone> <out>: the source upstream's modules compile into the jar, by licence.
notices_source() {
  local clone=$1 out=$2 file header rel list apache=() mit=() openatx=() scrcpy=() patch_copyright
  list=$(mktemp) || fail "could not create a temporary file"
  notices_find "$list" "$clone/app/src/main" "$clone/uicore/src/main" "$clone/uiautomator2/src/main" -type f \
    \( -name '*.java' -o -name '*.kt' -o -name '*.aidl' \)
  while IFS= read -r -d '' file; do
    rel=${file#"$clone/"}
    header=$(head -n 40 "$file") || fail "could not read $file"
    if [[ $header == *'All Rights Reserved'* || $header == *'GNU'* ]]; then
      fail "$rel has a licence header notices.sh does not handle"
    elif [[ $header == *'Licensed under the Apache License, Version 2.0'* ]]; then
      apache+=("$file")
    elif [[ $header == *'Permission is hereby granted, free of charge'* ]]; then
      mit+=("$file")
    elif [[ $header == *[Cc]opyright* || $header == *[Ll]icen[cs]e* ]]; then
      fail "$rel has a licence header notices.sh does not handle"
    elif [[ $rel == uicore/src/main/java/com/genymobile/scrcpy/* ]]; then
      scrcpy+=("$file")
    elif [[ $rel == app/src/main/* || $rel =~ ^uicore/src/main/java/(mirror|proxy|utils|uiautomator)/ ]]; then
      openatx+=("$file")
    else
      fail "$rel has no licence header and is not in a directory notices.sh knows the origin of"
    fi
  done <"$list"
  rm -f "$list"
  [[ ${#apache[@]} -gt 0 && ${#mit[@]} -gt 0 && ${#scrcpy[@]} -gt 0 ]] ||
    fail "found no source files in $clone"
  # thumbjar's own copyright line, from the licence events.patch is written under.
  patch_copyright=$(grep -m 1 '^Copyright ' "$vendor_dir/../../LICENSE") ||
    fail "found no copyright line in thumbjar's LICENSE"

  # copyright_lines <files...>: the files' distinct copyright lines, without comment markers.
  copyright_lines() {
    grep -hoE 'Copyright (\([Cc]\) )?[0-9]{4}.*' "$@" | sed -E 's/[[:space:]]*$//' | sort -u ||
      fail "could not read copyright lines"
  }

  {
    cat <<EOF
Upstream's own code, and events.patch
-------------------------------------

The ${#mit[@]} files in upstream's modules with an MIT header, and the ${#openatx[@]} files without a header in
upstream's own packages, are upstream's code under its MIT licence:

EOF
    cat "$clone/LICENSE" || fail "could not read $clone/LICENSE"
    echo
    echo "Copyright lines in those files:"
    echo
    copyright_lines "${mit[@]}" | sed 's/^/  /'
    cat <<EOF

events.patch, thumbjar's change to upstream (part of the files above), is under the same MIT licence, with thumbjar's
copyright notice:

  $patch_copyright

Source copied into upstream's modules
-------------------------------------

EOF
    echo "${#apache[@]} files in upstream's uiautomator2 and uicore modules carry an Apache License 2.0 header (the"
    echo "licence's text is in \"Licence texts\" below), with these copyright lines:"
    echo
    copyright_lines "${apache[@]}" | sed 's/^/  /'
    echo
    cat "$vendor_dir/notices/source/scrcpy.txt" || fail "could not read notices/source/scrcpy.txt"
  } >>"$out"
}

# notices_maven <gradle notices dir> <out>: the external modules on `:app:debugRuntimeClasspath`.
notices_maven() {
  local dir=$1 out=$2 coordinates key note licence name url id has_text files file list used=() line fields normalized apache
  local -A ids=()
  [[ -s $dir/components.tsv ]] || fail "notices.gradle wrote no $dir/components.tsv"
  apache=$(notices_normalized "$vendor_dir/notices/licences/Apache-2.0.txt")
  {
    cat <<'EOF'

Libraries
---------

The external modules Gradle resolved for :app:debugRuntimeClasspath, with the licence their POM declares, followed
by the licence and notice files in their own artifacts.
EOF
    while IFS= read -r line; do
      IFS=$'\t' read -r -a fields <<<"$line"
      coordinates=${fields[0]}
      [[ ${#fields[@]} -ge 2 ]] || fail "$coordinates declares no licence in its POM or its parents'"
      key=${coordinates%:*}
      note=$vendor_dir/notices/maven/${coordinates//:/_}.txt
      echo
      echo "== $coordinates"
      has_text=false
      ids=()
      for licence in "${fields[@]:1}"; do
        name=${licence%%|*}
        url=${licence#*|}
        id=$(notices_licence_id "$name")
        ids[$id]=1
        echo "Licence: $name${url:+ ($url)}"
      done
      files=()
      if [[ -d $dir/files/$key ]]; then
        list=$(mktemp) || fail "could not create a temporary file"
        notices_find "$list" "$dir/files/$key" -type f
        while IFS= read -r -d '' file; do files+=("$file"); done <"$list"
        rm -f "$list"
      fi
      for file in "${files[@]}"; do
        echo
        echo "-- ${file#"$dir/files/$key/"} from its artifact:"
        echo
        normalized=$(notices_normalized "$file")
        if [[ $normalized == "$apache" ]]; then
          echo "(the Apache License 2.0, whose text is in \"Licence texts\" below)"
        else
          cat "$file" || fail "could not read $file"
          has_text=true
        fi
      done
      if [[ -f $note ]]; then
        used+=("$note")
        echo
        cat "$note" || fail "could not read $note"
        has_text=true
      fi
      # Apache-2.0's text is below. Every other licence needs its text (and copyright lines) from the artifact or
      # from notices/.
      if [[ ${!ids[*]} != Apache-2.0 ]] && ! $has_text; then
        fail "$coordinates is under ${!ids[*]}, but its artifact has no licence file and there is no $note"
      fi
      if [[ -n ${ids[EPL-1.0]:-} && ! -f $note ]]; then
        fail "$coordinates is under the EPL, which needs a statement of where its source is in $note"
      fi
    done <"$dir/components.tsv"
  } >>"$out"
  for note in "$vendor_dir"/notices/maven/*.txt; do
    [[ " ${used[*]} " == *" $note "* ]] ||
      fail "${note#"$vendor_dir/"} is for a module that is not on the runtime classpath any more"
  done
}

# write_notices runs under build.sh's `set -euo pipefail`, so a failing command in it, including one in `$(...)` or
# a pipeline, stops the build. Do not call it, or its parts, after `||`, `&&`, `!` or in an `if`, where bash ignores
# `set -e`.
write_notices() {
  local out=$1 clone=$2 dir=$3
  : >"$out"
  cat >>"$out" <<EOF
Notices for u2.jar
==================

u2.jar is the uiautomator2 server from https://github.com/openatx/android-uiautomator-server-jar at commit
$UPSTREAM_COMMIT (tag $UPSTREAM_TAG), with thumbjar's events.patch
(https://github.com/portabletext/thumbjar/tree/main/vendor/u2). It is not under one licence: it contains components
under the separate licences listed below, and each component is under its own licence and notices. This file is
written by the same build as the jar.

EOF
  notices_source "$clone" "$out"
  notices_maven "$dir" "$out"
  {
    cat <<'EOF'

Licence texts
-------------

== Apache License 2.0

EOF
    cat "$vendor_dir/notices/licences/Apache-2.0.txt"
    printf '\n== Mozilla Public License 2.0\n\n'
    cat "$vendor_dir/notices/licences/MPL-2.0.txt"
  } >>"$out"
}
