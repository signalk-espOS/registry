# espOS firmware registry

The list of ready-made firmware for ESP32 boards on Signal K boats, built on
[espOS](https://github.com/signalk-espOS/espOS). The
[signalk-espos-manager](https://github.com/signalk-espOS/signalk-espos-manager)
plugin and the [web flasher](https://signalk-espos.github.io/signalk-espos-manager/flash/)
read it to offer firmware for a new board and updates for the ones on a boat.

If you want to install firmware, you don't need anything here: use the
manager or the flasher. This page is for developers who want their firmware
listed.

Each project is one file under [`projects/`](projects). CI resolves their
GitHub releases into [`index.json`](index.json), which is what the plugin
fetches. That is a single request without a login, so a boat needs no token
and hits no rate limit.

Next to the projects sit the boards they run on, under [`boards/`](boards),
and the jobs a boat owner wants done, under [`usecases/`](usecases). The
flasher starts from those: "what do you want to do?" or "which board do you
have?", rather than from a firmware name.

## Adding your firmware

1. Publish your firmware as GitHub releases. espOS's reusable
   [`release-firmware.yml`](https://github.com/signalk-espOS/espOS/blob/main/docs/releasing.md#releasing-a-firmware)
   builds, attaches and mirrors them in the shape this registry reads.
2. Fork this repository and add **one file**, `projects/<your-id>.json`. Copy an
   existing entry; the fields are described in
   [`schema/project.schema.json`](schema/project.schema.json). Leave
   `index.json` alone: it is rebuilt after your pull request merges.
3. Open a pull request titled `add: <your-id>`.

CI checks the entry and shows what it resolves to -- how many releases and
builds, and how many a browser can flash. A maintainer reviews new entries.
Once merged, the index is rebuilt within minutes and your firmware appears in
the Signal K plugin and the hosted flasher.

Later releases are picked up by an hourly rebuild, which GitHub can run hours
late. An official project's release workflow asks for a rebuild as soon as its
assets are published, by sending this repository a `firmware-released` event:

```sh
gh api -X POST repos/signalk-espOS/registry/dispatches -f event_type=firmware-released
```

That takes a token that may write this repository's contents, which official
projects get from the organisation's release App. Other projects cannot send
it: their releases arrive with the hourly rebuild, or sooner when a maintainer
runs the Reindex workflow by hand.

To see the same result before opening the pull request (Node 24, and a token,
because GitHub allows 60 unauthenticated requests an hour):

```sh
export GH_TOKEN=$(gh auth token)   # or GITHUB_TOKEN
node scripts/validate.mjs
node scripts/reindex.mjs           # rewrites index.json locally; do not commit it
```

### The field people get wrong

`app` must be your firmware's **CMake `project()` name**, which the device
reports from `/api/v1/system/ping` and announces over mDNS. It is not the
repository name, and not `espos_start_opts_t.app_name`.

espOS matches an update manifest on that string, so getting it wrong means
devices never find their updates and nothing says why. Check it against a
running device:

```sh
curl http://your-device.local/api/v1/system/ping
# {"app":"cockpit","version":"1.2.0","auth":false}
```

### Publishing releases the registry can read

Attach two files per target to each GitHub release:

- `<name>-<target>-v<version>-merged.bin`, the full-flash image for a board
  being set up for the first time;
- `<name>-<target>-v<version>-ota.bin`, the application image for updates.

If your names carry no target segment, declare anchored `assets` patterns in
your entry and list exactly one target, so the mapping stays unambiguous. A
build whose target cannot be established is skipped rather than guessed: the
wrong image is one a device rejects only after the whole download.

### Boards

List every board your firmware supports. A board is what someone recognises on
a shop page, and it is what the flasher asks about first: "which board do you
have?", then what can run on it. Several projects can offer the same board,
and nothing needs coordinating between them.

Use the id of a board in [`boards/`](boards) where one fits, and the entry needs
only what is particular to your image: `target`, `assetSegment`, `reportedAs`,
`flashMinBytes`, and notes about your firmware on it. The name, notes and shop
link are filled in from the board file; its photo and features are listed with
it in the index's `boards`. Say how far you have taken it with `support`:
`tested` on your bench, `community` when a user reported it working, `builds`
when you only build for it. Tested boards are offered first.

**One image per flash size.** Many boards are sold with 4, 8, 16 or 32 MB of
flash, and a partition table is fixed to one size. espOS's release workflow
lays the same build out once per table (`flash_tables`) and publishes
`<name>-<tag>-merged-<size>mb.bin` (for example `-merged-16mb.bin`) next to
`-merged.bin`. The index lists them, smallest first, as the build's
`mergedByFlash` (`flashBytes`, `url`, `webUrl`, `bytes`, `sha256`), found by
name from the merged image your pattern matched, so `assets` needs no change.
When the default image is mirrored, a size the mirror lacks is left out. The
manager's flasher (from the release with signalk-espos-manager #66) reads the
chip and writes the largest that fits; an older flasher writes `-merged.bin`. The OTA image is the same for every size. Set `flashMinBytes` to the
smallest size you publish an image for.

When one image runs on several boards, list them in `runsOn`; the BLE gateway's
single P4 image does this for the PoE board and both touch displays.

**Two boards on one chip needs one extra step.** espOS matches an update on
chip alone, so if you ship a separate image per board, the registry is the only
place that can tell them apart. That takes two halves, and **both** are
required:

1. a `board` named group in your `assets` patterns, and
2. an `assetSegment` on each of those boards, matching what the group captures.

The cockpit does this for its two P4 panels:

```jsonc
"assets": {
  "merged": "^p4_cockpit-v?(?<version>[0-9][^-]*)(?:-(?<board>[a-z0-9]+))?-merged\\.bin$"
},
"boards": [
  { "id": "waveshare-p4-touch-7b",  "target": "esp32p4", "assetSegment": "7b" },
  { "id": "waveshare-p4-touch-x-7", "target": "esp32p4", "assetSegment": "x7" }
]
```

so `p4_cockpit-v1.3.2-7b-merged.bin` resolves to the 7B and nothing else.

A segment may contain hyphens (`aptinex-isolpoe`), and the name needs no chip
in it: an asset tied to a board takes that board's `target`. The BLE gateway's
`ble-gateway-aptinex-isolpoe-v1.5.0-ota.bin` is an ESP32 image because the
`aptinex-isolpoe` board is.

**A device that reports no board.** The Signal K manager knows which board a
running device is from what its firmware reports in `hardware.board`, joined
to an entry by `reportedAs`. On a chip with one board, a device that reports
nothing is that board. On a chip with several, it is withheld every update,
because it could be any of them. When the image already in the field never
reported a board and you add a second board for the same chip, that would
strand every device on the first: give the new board's firmware a name to
report, declare it as the new board's `reportedAs`, and mark the board whose
firmware reports none with `"reportsNoBoard": true`. The BLE gateway does this
for its ESP32 dev kit image beside the Aptinex IsolPoE's. The flag counts only
while every other board on that chip declares `reportedAs`, so one board that
declares neither may not be silent too; validation refuses an entry where it
would be ignored.

With either half missing, no image can be tied to a board, and **every** image
for that chip is withheld rather than offered as a guess. On a display panel
the wrong one is usually a black screen, which looks like a hardware fault
rather than a wrong download. CI rejects that shape and tells you which half is
missing, so you find out on the pull request instead of after publishing.

If each of your boards is the only board for its chip, you need none of this: a
target segment in the filename is enough, and you can point `assetSegment` at
the target itself (the BLE gateway does exactly that).

### Which espOS a build was made with

Generated, not declared: the reindexer reads your espOS submodule pin at each
release tag and records the version that release was built against, as `espos`
on the release, alongside `esposLatest` at the top of the index. A consumer can
then say "this firmware is one espOS release behind". A web flasher talking
to a blank board has no other way to know, since a blank board cannot be
asked.

Nothing is required of you if your submodule lives at `espos`. If it lives
elsewhere, set `esposSubmodule` to its path.

The match is exact: a release pinned to an untagged espOS commit records no
version rather than the nearest tag, because naming a version the build was not
made from is worse than saying nothing.

### Signing

A device accepts only firmware signed with the key it was flashed with. So:

- moving a device to firmware signed with another key needs a USB cable, not an
  over-the-air update;
- a release built with a throwaway key (`signed: false`) will flash but accept
  no updates afterwards. Every build of it is indexed with `"unsigned": true`,
  and the plugin says so;
- changing your signing key strands every device already in the field. Record
  it as `signingKeyId` so that change is visible rather than silent.

`signingKeyId` is the first 16 hex characters of the key's Secure Boot V2
public-key digest, in lower case with no spaces. A device on an espOS release
after 0.15.0 reports the same value as `running.key_fp` in
`GET /api/v1/ota/status` (espOS's default signed-update setting; an original
ESP32 needs chip revision 3), so the plugin can see that an update would be
refused before sending it. Read it from any of your released images, or from
the key itself:

```sh
# the first 8 bytes of "Public key digest for block 0: b3 38 1b 48 b9 cc 99 41 …"
espsecure signature-info-v2 my-firmware-esp32c6-v1.0.0-ota.bin \
  | grep -m1 'Public key digest' | cut -d: -f2 | tr -d ' ' | cut -c1-16
# or from the key file
espsecure digest-sbv2-public-key --keyfile signing_key.pem -o digest.bin
od -An -tx1 digest.bin | tr -d ' \n' | cut -c1-16
```

The id covers every release of the project, so it records the key you sign
with now. After a key change, devices still on the old key are shown as
needing USB even for older releases signed with it.

Each build also carries `otaSha256` and `mergedSha256`, taken from the digest
GitHub records for the asset. The plugin checks the mirrored OTA image
against `otaSha256` and copies it into the manifest, where espOS shows it but
does not verify it: the image's signature is what the device trusts.

## The board catalogue

[`boards/`](boards) holds one file per physical board, described the way its
owner would recognise it: vendor, model, a photo, and what it has (Ethernet,
CAN, a display, relays). The fields are in
[`schema/board.schema.json`](schema/board.schema.json).

The list is curated: add a board when someone has run espOS firmware on it, not
because it exists. A list of every ESP32 board on the market would tell an owner
nothing about what actually works.

Two fields help the flasher recognise a board before anything is written to it:
`usbBridge`, the USB-to-serial chip a browser can read, and `factoryApps`, the
project names the vendor's own firmware reports. Both are hints, never proof.

`flashBytes` is the flash of the model the entry names. A board sold in
several sizes lists every one in `flashSizes`, so the flasher can say which
sizes a firmware supports before anything is connected.

A photo goes in `image` only when its licence allows it, with whose it is in
`imageCredit`.

## Use cases

[`usecases/`](usecases) holds the jobs the flasher offers on its start screen,
in an owner's words: "Bring Bluetooth sensors into Signal K". Each names the
projects that do it (none yet is allowed: the flasher shows it as coming) and,
in `reasons`, why a board suits the job. The fields are in
[`schema/usecase.schema.json`](schema/usecase.schema.json).

The index lists, for each use case, the boards its projects run on: those with
every feature in its `needs` first (`fits`), then tested ones, then the most
used, counted from release downloads. An image several
boards share has its downloads split between them, since a download cannot say
which board it went to. Counts change on nearly every run, so on their own they
do not cause a commit: they refresh on the first run after the index is a day
old, or sooner with any other change to it.

## What a valid entry does and does not mean

Firmware cannot be tested in CI the way an npm package can, because that
needs the board. So CI checks that an entry is well-formed, that its
repository exists and which release assets its patterns find. It does not prove the firmware works.

`official` marks projects maintained by the signalk-espOS organisation.
Everything else is community-contributed, and the plugin labels it that way.

## Licence

The registry data is Apache-2.0. Each listed project carries its own licence.
