import { useLingui } from '@lingui/react/macro';

/** A level above the one a form sets, whose value an empty field takes. */
export type InheritSource = 'farm' | 'location' | 'place' | 'model' | 'profile';

/** "Inherited: on, from the farm": what applies while the field is empty, and where it comes from. */
export function useInheritedLabel(): (value: string, from: InheritSource | undefined) => string {
  const { t } = useLingui();
  return (value, from) => {
    const source = {
      farm: t`from the farm`,
      location: t`from the location`,
      place: t`from the place`,
      model: t`from the model`,
      profile: t`from the profile`,
    }[from ?? 'farm'];
    return t`Inherited: ${value}, ${source}`;
  };
}
