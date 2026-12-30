# Changelog

release-please writes this file from the Conventional Commit messages merged since the last release:
features, fixes, performance changes and reverts. See "Releases" in `CONTRIBUTING.md`.

## [0.2.0](https://github.com/Obramko/plastic-barrel/compare/v0.1.0...v0.2.0) (2026-12-30)


### Features

* an order with several dates ([#181](https://github.com/Obramko/plastic-barrel/issues/181)) ([b8db305](https://github.com/Obramko/plastic-barrel/commit/b8db3059883ee4e74cee47d1f73d73b60c362414))
* change a spool, load and unload filament from the bot ([#189](https://github.com/Obramko/plastic-barrel/issues/189)) ([2a48eca](https://github.com/Obramko/plastic-barrel/commit/2a48eca0fc71b9bd0037b5ab6b88bd4cb7b0cd35))
* count a file that repeats its plate pass by pass ([#174](https://github.com/Obramko/plastic-barrel/issues/174)) ([ac17946](https://github.com/Obramko/plastic-barrel/commit/ac1794629d4fe18152c857aeb7d4918d6f3f8ba5))
* fill beds on the server while the page is closed ([#194](https://github.com/Obramko/plastic-barrel/issues/194)) ([7786a55](https://github.com/Obramko/plastic-barrel/commit/7786a5538d9e47e8262cbbc5312d84beb3563205))
* fill the bed from the page of a part ([#198](https://github.com/Obramko/plastic-barrel/issues/198)) ([1ca3bfc](https://github.com/Obramko/plastic-barrel/commit/1ca3bfc1014e130bcf847d7a77e9724446827254))
* fill the bed with copies of a plate's part ([#192](https://github.com/Obramko/plastic-barrel/issues/192)) ([c332233](https://github.com/Obramko/plastic-barrel/commit/c3322336ef0ce56a43023a2cd32b3ef738daa3b2))
* **fill:** beds without a project, and a choice of parts ([#205](https://github.com/Obramko/plastic-barrel/issues/205)) ([b5fa98e](https://github.com/Obramko/plastic-barrel/commit/b5fa98e31548431f24ebc91be089d8d29908aef0))
* **fill:** find more copies of a part that lies at an angle ([#206](https://github.com/Obramko/plastic-barrel/issues/206)) ([87553e1](https://github.com/Obramko/plastic-barrel/commit/87553e1f8138438bdfc1eaafefa172d7283aef63))
* **fill:** turn parts with platenest 0.5.0 instead of our own code ([#208](https://github.com/Obramko/plastic-barrel/issues/208)) ([5a70d06](https://github.com/Obramko/plastic-barrel/commit/5a70d06ff69093750246a519919c044b54880ebc))
* find anything on the farm by name ([#172](https://github.com/Obramko/plastic-barrel/issues/172)) ([fc734fa](https://github.com/Obramko/plastic-barrel/commit/fc734faf5a729f915306758cde7122efb45641ec))
* give every filled bed a plate that knows its file ([#193](https://github.com/Obramko/plastic-barrel/issues/193)) ([8b16661](https://github.com/Obramko/plastic-barrel/commit/8b166616b129f636604206a928c9f65e8fa7b260))
* give the AI's answers paragraphs, steps, links and pictures ([#157](https://github.com/Obramko/plastic-barrel/issues/157)) ([e958845](https://github.com/Obramko/plastic-barrel/commit/e95884571b21a5edd76a7739148efc6941c3f5cd))
* lead a person through a filament change ([#160](https://github.com/Obramko/plastic-barrel/issues/160)) ([358840c](https://github.com/Obramko/plastic-barrel/commit/358840c353c1668b7e11a0b65d6fcf80bda02d78))
* let people's AI clients read the farm over MCP ([#173](https://github.com/Obramko/plastic-barrel/issues/173)) ([dcd1856](https://github.com/Obramko/plastic-barrel/commit/dcd185650188fb7701565b0f01607cbf52755105))
* merge parts of the catalog that are the same thing ([#200](https://github.com/Obramko/plastic-barrel/issues/200)) ([ca97fbb](https://github.com/Obramko/plastic-barrel/commit/ca97fbbb6aed7654a19366214f7d54f4b532acd3))
* move a printer with its camera in view ([#166](https://github.com/Obramko/plastic-barrel/issues/166)) ([bef5d69](https://github.com/Obramko/plastic-barrel/commit/bef5d69fecdccc8f34876649ef9568f9a80a80e2))
* name the models checked for commands in the bot ([#185](https://github.com/Obramko/plastic-barrel/issues/185)) ([30aa4bb](https://github.com/Obramko/plastic-barrel/commit/30aa4bb6b28171394bfd46745003252d4f0d36a8))
* print the part an order lacks for its nearest date first ([#182](https://github.com/Obramko/plastic-barrel/issues/182)) ([90d0d71](https://github.com/Obramko/plastic-barrel/commit/90d0d7111bdb7288fbf0b0e7f870b8395e426e60))
* replace a farm that holds data with an archive ([#175](https://github.com/Obramko/plastic-barrel/issues/175)) ([9c78394](https://github.com/Obramko/plastic-barrel/commit/9c78394f4b5e29bd0cff14cd06c3d6423997496e))
* restore an archive whose encryption key is lost ([#176](https://github.com/Obramko/plastic-barrel/issues/176)) ([d724338](https://github.com/Obramko/plastic-barrel/commit/d72433855428708ca2aba0d40aa2ebc13eb6bfe5))
* say which filament profile holds a plate up and where to link it ([#201](https://github.com/Obramko/plastic-barrel/issues/201)) ([746c60d](https://github.com/Obramko/plastic-barrel/commit/746c60d3b55aa53817a9aab092ad561edc09bb08))
* **scheduler:** let only the plate with an unknown filament wait ([#202](https://github.com/Obramko/plastic-barrel/issues/202)) ([aeeea2b](https://github.com/Obramko/plastic-barrel/commit/aeeea2b6f19676d73581177de43fcc0233e37731))
* show every printer profile when filling a bed ([#199](https://github.com/Obramko/plastic-barrel/issues/199)) ([983dc6c](https://github.com/Obramko/plastic-barrel/commit/983dc6c55e62c12acd3cc41ee3eed3b096f76e49))
* show what a printer's camera sees in the AI's answers ([#165](https://github.com/Obramko/plastic-barrel/issues/165)) ([6ed03f8](https://github.com/Obramko/plastic-barrel/commit/6ed03f81714fa6ae9895e57cbb2adf4a7d215599))
* spool grams corrected for the printer ([#180](https://github.com/Obramko/plastic-barrel/issues/180)) ([65a51d8](https://github.com/Obramko/plastic-barrel/commit/65a51d82b8cfce715456f1cd79c7c8dd114acf53))
* **spools:** warn before the spool of a running print runs out ([#212](https://github.com/Obramko/plastic-barrel/issues/212)) ([5ccfc64](https://github.com/Obramko/plastic-barrel/commit/5ccfc6407ab22b1e87d9018e775e8813caed4c86))
* teams in the queue condition on who is on shift ([#171](https://github.com/Obramko/plastic-barrel/issues/171)) ([2b2d484](https://github.com/Obramko/plastic-barrel/commit/2b2d4841a8e6ffa101d5e5f4e684f994e5e330ce))
* tell the farm what to do in plain words, stage 1 ([#184](https://github.com/Obramko/plastic-barrel/issues/184)) ([0596fdd](https://github.com/Obramko/plastic-barrel/commit/0596fdd87d922a05d229626beefea5944bca9346))
* **web:** a spool beside a printer's name shows its filament sensor ([#163](https://github.com/Obramko/plastic-barrel/issues/163)) ([8c0ac78](https://github.com/Obramko/plastic-barrel/commit/8c0ac788b6c14260cb012874f3c459753c68297d))


### Fixes

* a menu that does not fit the screen scrolls ([#177](https://github.com/Obramko/plastic-barrel/issues/177)) ([3854279](https://github.com/Obramko/plastic-barrel/commit/38542792c3053acbd6a3bcc420ece7933e5658bd))
* a printer without a choice of plates starts once cleared ([#167](https://github.com/Obramko/plastic-barrel/issues/167)) ([12c8b68](https://github.com/Obramko/plastic-barrel/commit/12c8b688dea017f7627a4c0adacbaf1472a48ae8))
* a stop no longer waits for a connection it has answered ([#170](https://github.com/Obramko/plastic-barrel/issues/170)) ([8fa3a2c](https://github.com/Obramko/plastic-barrel/commit/8fa3a2c6b1d23c63897550c13864395e69b9b813))
* answer work at a printer from the documentation first ([#156](https://github.com/Obramko/plastic-barrel/issues/156)) ([cc5489c](https://github.com/Obramko/plastic-barrel/commit/cc5489c3a6e1db44e190cd5683a12de36d22e59b))
* count a spool changed before a print on several tools begins ([#209](https://github.com/Obramko/plastic-barrel/issues/209)) ([0377b28](https://github.com/Obramko/plastic-barrel/commit/0377b28ebc40e9e86a500458546719b40339e0a5))
* **fill:** search anew for beds that were found by the rules before [#206](https://github.com/Obramko/plastic-barrel/issues/206) ([#207](https://github.com/Obramko/plastic-barrel/issues/207)) ([6a5568d](https://github.com/Obramko/plastic-barrel/commit/6a5568d8d38b1a0a3c0ae5fb02c87662a49a7a17))
* **fill:** six faults of filling a bed ([#203](https://github.com/Obramko/plastic-barrel/issues/203)) ([9d7eb5f](https://github.com/Obramko/plastic-barrel/commit/9d7eb5f6f0069a122496a0f46a1bf7eede76b4bc))
* forecast every order from what is known of its parts ([#183](https://github.com/Obramko/plastic-barrel/issues/183)) ([467629b](https://github.com/Obramko/plastic-barrel/commit/467629bb9e480d8b4394161b9f6fdffedfa98190))
* keep a spool set in Fluidd on the head it was set for ([#190](https://github.com/Obramko/plastic-barrel/issues/190)) ([e3b14b7](https://github.com/Obramko/plastic-barrel/commit/e3b14b74f6673d5b9c7b8161eb67ca44fe34011f))
* keep the spools of a print on several heads right when the printer switches them ([#211](https://github.com/Obramko/plastic-barrel/issues/211)) ([daebffd](https://github.com/Obramko/plastic-barrel/commit/daebffd3ad3fd7df8b5be72a6d593ac13421f000))
* lists on a kiosk are large enough to tap and stand out ([#161](https://github.com/Obramko/plastic-barrel/issues/161)) ([69509d1](https://github.com/Obramko/plastic-barrel/commit/69509d1bdc8561a8cf9d3632880033e497288e42))
* **notifications:** ring once about a spool and count every replacement ([#210](https://github.com/Obramko/plastic-barrel/issues/210)) ([31f4a48](https://github.com/Obramko/plastic-barrel/commit/31f4a483ce1f27f08f7daeebb9d8407859ddf8ea))
* **orca-plugin:** find the farm address of a printer profile again ([#204](https://github.com/Obramko/plastic-barrel/issues/204)) ([7edc9c3](https://github.com/Obramko/plastic-barrel/commit/7edc9c370634eb8b0f94cfb28c7467ba22c6abeb))
* **spools:** show an idle head's colours, name, maker and comment ([#213](https://github.com/Obramko/plastic-barrel/issues/213)) ([81a02bd](https://github.com/Obramko/plastic-barrel/commit/81a02bd8fe1b633c5c5ed2fe362328ade86a68f9))
* start a print after a long wait on a prepared printer ([#168](https://github.com/Obramko/plastic-barrel/issues/168)) ([67670e8](https://github.com/Obramko/plastic-barrel/commit/67670e8753c57797c528b3fb45d593a57aac3548))
* **web:** show every tab of a page on a computer ([#186](https://github.com/Obramko/plastic-barrel/issues/186)) ([4f2dbcb](https://github.com/Obramko/plastic-barrel/commit/4f2dbcbdc6c6227791767671641f3b621a16d7b3))


### Performance

* answer questions in the bot sooner ([#188](https://github.com/Obramko/plastic-barrel/issues/188)) ([9f0b17d](https://github.com/Obramko/plastic-barrel/commit/9f0b17db0ad43e8f30ec84cb2e5d580deb9637b9))
* forecast sooner and animate the logo cheaply ([#196](https://github.com/Obramko/plastic-barrel/issues/196)) ([28b05d2](https://github.com/Obramko/plastic-barrel/commit/28b05d230d7b9945c16f2e64ef8ca2861d5399dc))

## 0.1.0 (2026-12-22)

First public release.
