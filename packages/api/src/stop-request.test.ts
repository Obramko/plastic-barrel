import { expect, it } from 'vitest';
import { StopRequest } from './stop-request.ts';

it('a stop asked for while the server starts happens once it has started, with the first reason', () => {
  const stops: string[] = [];
  const request = new StopRequest((why) => stops.push(why));
  request.ask('SIGTERM');
  request.ask('SIGINT');
  expect(stops).toEqual([]);
  request.started();
  expect(stops).toEqual(['SIGTERM']);
});

it('a stop asked for after the start happens at once', () => {
  const stops: string[] = [];
  const request = new StopRequest((why) => stops.push(why));
  request.started();
  expect(stops).toEqual([]);
  request.ask('SIGTERM');
  expect(stops).toEqual(['SIGTERM']);
});
