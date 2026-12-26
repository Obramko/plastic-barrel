# Changelog

release-please writes this file from the Conventional Commit messages merged since the last release:
features, fixes, performance changes and reverts. See "Releases" in `CONTRIBUTING.md`.

## [0.2.0](https://github.com/Obramko/plastic-barrel/compare/v0.1.0...v0.2.0) (2026-12-26)


### Features

* an order with several dates ([#181](https://github.com/Obramko/plastic-barrel/issues/181)) ([b8db305](https://github.com/Obramko/plastic-barrel/commit/b8db3059883ee4e74cee47d1f73d73b60c362414))
* change a spool, load and unload filament from the bot ([#189](https://github.com/Obramko/plastic-barrel/issues/189)) ([2a48eca](https://github.com/Obramko/plastic-barrel/commit/2a48eca0fc71b9bd0037b5ab6b88bd4cb7b0cd35))
* count a file that repeats its plate pass by pass ([#174](https://github.com/Obramko/plastic-barrel/issues/174)) ([ac17946](https://github.com/Obramko/plastic-barrel/commit/ac1794629d4fe18152c857aeb7d4918d6f3f8ba5))
* find anything on the farm by name ([#172](https://github.com/Obramko/plastic-barrel/issues/172)) ([fc734fa](https://github.com/Obramko/plastic-barrel/commit/fc734faf5a729f915306758cde7122efb45641ec))
* give the AI's answers paragraphs, steps, links and pictures ([#157](https://github.com/Obramko/plastic-barrel/issues/157)) ([e958845](https://github.com/Obramko/plastic-barrel/commit/e95884571b21a5edd76a7739148efc6941c3f5cd))
* lead a person through a filament change ([#160](https://github.com/Obramko/plastic-barrel/issues/160)) ([358840c](https://github.com/Obramko/plastic-barrel/commit/358840c353c1668b7e11a0b65d6fcf80bda02d78))
* let people's AI clients read the farm over MCP ([#173](https://github.com/Obramko/plastic-barrel/issues/173)) ([dcd1856](https://github.com/Obramko/plastic-barrel/commit/dcd185650188fb7701565b0f01607cbf52755105))
* move a printer with its camera in view ([#166](https://github.com/Obramko/plastic-barrel/issues/166)) ([bef5d69](https://github.com/Obramko/plastic-barrel/commit/bef5d69fecdccc8f34876649ef9568f9a80a80e2))
* name the models checked for commands in the bot ([#185](https://github.com/Obramko/plastic-barrel/issues/185)) ([30aa4bb](https://github.com/Obramko/plastic-barrel/commit/30aa4bb6b28171394bfd46745003252d4f0d36a8))
* print the part an order lacks for its nearest date first ([#182](https://github.com/Obramko/plastic-barrel/issues/182)) ([90d0d71](https://github.com/Obramko/plastic-barrel/commit/90d0d7111bdb7288fbf0b0e7f870b8395e426e60))
* replace a farm that holds data with an archive ([#175](https://github.com/Obramko/plastic-barrel/issues/175)) ([9c78394](https://github.com/Obramko/plastic-barrel/commit/9c78394f4b5e29bd0cff14cd06c3d6423997496e))
* restore an archive whose encryption key is lost ([#176](https://github.com/Obramko/plastic-barrel/issues/176)) ([d724338](https://github.com/Obramko/plastic-barrel/commit/d72433855428708ca2aba0d40aa2ebc13eb6bfe5))
* show what a printer's camera sees in the AI's answers ([#165](https://github.com/Obramko/plastic-barrel/issues/165)) ([6ed03f8](https://github.com/Obramko/plastic-barrel/commit/6ed03f81714fa6ae9895e57cbb2adf4a7d215599))
* spool grams corrected for the printer ([#180](https://github.com/Obramko/plastic-barrel/issues/180)) ([65a51d8](https://github.com/Obramko/plastic-barrel/commit/65a51d82b8cfce715456f1cd79c7c8dd114acf53))
* teams in the queue condition on who is on shift ([#171](https://github.com/Obramko/plastic-barrel/issues/171)) ([2b2d484](https://github.com/Obramko/plastic-barrel/commit/2b2d4841a8e6ffa101d5e5f4e684f994e5e330ce))
* tell the farm what to do in plain words, stage 1 ([#184](https://github.com/Obramko/plastic-barrel/issues/184)) ([0596fdd](https://github.com/Obramko/plastic-barrel/commit/0596fdd87d922a05d229626beefea5944bca9346))
* **web:** a spool beside a printer's name shows its filament sensor ([#163](https://github.com/Obramko/plastic-barrel/issues/163)) ([8c0ac78](https://github.com/Obramko/plastic-barrel/commit/8c0ac788b6c14260cb012874f3c459753c68297d))


### Fixes

* a menu that does not fit the screen scrolls ([#177](https://github.com/Obramko/plastic-barrel/issues/177)) ([3854279](https://github.com/Obramko/plastic-barrel/commit/38542792c3053acbd6a3bcc420ece7933e5658bd))
* a printer without a choice of plates starts once cleared ([#167](https://github.com/Obramko/plastic-barrel/issues/167)) ([12c8b68](https://github.com/Obramko/plastic-barrel/commit/12c8b688dea017f7627a4c0adacbaf1472a48ae8))
* a stop no longer waits for a connection it has answered ([#170](https://github.com/Obramko/plastic-barrel/issues/170)) ([8fa3a2c](https://github.com/Obramko/plastic-barrel/commit/8fa3a2c6b1d23c63897550c13864395e69b9b813))
* answer work at a printer from the documentation first ([#156](https://github.com/Obramko/plastic-barrel/issues/156)) ([cc5489c](https://github.com/Obramko/plastic-barrel/commit/cc5489c3a6e1db44e190cd5683a12de36d22e59b))
* forecast every order from what is known of its parts ([#183](https://github.com/Obramko/plastic-barrel/issues/183)) ([467629b](https://github.com/Obramko/plastic-barrel/commit/467629bb9e480d8b4394161b9f6fdffedfa98190))
* lists on a kiosk are large enough to tap and stand out ([#161](https://github.com/Obramko/plastic-barrel/issues/161)) ([69509d1](https://github.com/Obramko/plastic-barrel/commit/69509d1bdc8561a8cf9d3632880033e497288e42))
* start a print after a long wait on a prepared printer ([#168](https://github.com/Obramko/plastic-barrel/issues/168)) ([67670e8](https://github.com/Obramko/plastic-barrel/commit/67670e8753c57797c528b3fb45d593a57aac3548))
* **web:** show every tab of a page on a computer ([#186](https://github.com/Obramko/plastic-barrel/issues/186)) ([4f2dbcb](https://github.com/Obramko/plastic-barrel/commit/4f2dbcbdc6c6227791767671641f3b621a16d7b3))


### Performance

* answer questions in the bot sooner ([#188](https://github.com/Obramko/plastic-barrel/issues/188)) ([9f0b17d](https://github.com/Obramko/plastic-barrel/commit/9f0b17db0ad43e8f30ec84cb2e5d580deb9637b9))

## 0.1.0 (2026-12-22)

First public release.
