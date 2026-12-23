/**
 * Teams (teams spec): named sets of people that a condition of "Who is on shift" takes in place of
 * listing each person. A team says who its people are, not when they are here nor what they may do.
 */
import type { ConditionGroup, ConditionNode } from './queue-conditions.ts';

export interface Team {
  id: string;
  name: string;
  /** Its people by user id; an account that was removed stays and is never here. */
  userIds: string[];
}

export const MAX_TEAM_NAME = 60;
export const MAX_TEAM_PEOPLE = 100;

/** Who a condition lists: the people it names, then the people of its teams, each once. */
export function listedPeople(
  leaf: { userIds: readonly string[]; teamIds?: readonly string[] | undefined },
  teams: readonly Team[],
): string[] {
  const listed = new Set(leaf.userIds);
  for (const teamId of leaf.teamIds ?? []) {
    for (const userId of teams.find((team) => team.id === teamId)?.userIds ?? []) {
      listed.add(userId);
    }
  }
  return [...listed];
}

/** The teams a tree names, each once, in the order of the tree. */
export function teamIdsOf(node: ConditionNode): string[] {
  if (node.type === 'group') return [...new Set(node.children.flatMap(teamIdsOf))];
  return 'teamIds' in node ? [...(node.teamIds ?? [])] : [];
}

/** The tree with the people of `teams` in the place of those teams; other teams stay. */
export function writeOutTeams(node: ConditionGroup, teams: readonly Team[]): ConditionGroup;
export function writeOutTeams(node: ConditionNode, teams: readonly Team[]): ConditionNode;
export function writeOutTeams(node: ConditionNode, teams: readonly Team[]): ConditionNode {
  if (node.type === 'group') {
    return { ...node, children: node.children.map((child) => writeOutTeams(child, teams)) };
  }
  if (!('userIds' in node) || node.teamIds === undefined) return node;
  const { teamIds, ...leaf } = node;
  const kept = teamIds.filter((teamId) => !teams.some((team) => team.id === teamId));
  return {
    ...leaf,
    userIds: listedPeople(node, teams),
    ...(kept.length === 0 ? {} : { teamIds: kept }),
  };
}
