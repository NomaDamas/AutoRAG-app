# Third-Party Notices — IeumOffice Integration

Dazzi embeds the open-source document editors and headless CLI engines from
**IeumOffice** (<https://github.com/pblsketch/ieumoffice>), which is licensed
under the **Apache License, Version 2.0**.

## Upstream Attribution

- **IeumOffice** (<https://github.com/pblsketch/ieumoffice>) — Apache License 2.0.
  Dazzi syncs and builds IeumOffice from its pinned upstream commit at build
  time (`scripts/sync-ieumoffice.mjs`, pinned in `src/shared/tool-pins.json`)
  and ships the upstream `LICENSE` and `NOTICE` files alongside the built
  runtime artifacts.
- **GenOffice** (<https://github.com/genspark-ai/genoffice>) — Copyright 2026
  Mainfunc, Inc., Apache License 2.0. IeumOffice is derived from GenOffice.
- **rhwp** (<https://github.com/edwardkim/rhwp>) — MIT License. Used for HWP
  and HWPX rendering and editing.

## Hancom HWP Public Specification Notice

Per the notice condition of Hancom Inc.'s published HWP file format
specification:

> 본 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여
> 개발하였습니다.

## Trademarks

"IeumOffice", "이음오피스", "GenOffice", "Microsoft", "Word", "Excel",
"PowerPoint", "한글", "한컴", "HWP", and "HWPX" are trademarks or registered
trademarks of their respective owners. Dazzi is not affiliated with, endorsed
by, or sponsored by any of those entities.
