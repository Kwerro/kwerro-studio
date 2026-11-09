// SPDX-License-Identifier: GPL-3.0-or-later

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_SETTINGS, type Settings, type SettingsPatch } from '@burrowly/shared';

const settingsKey = ['settings'] as const;

/** The app's settings; the defaults until main has answered. */
export function useSettings(): Settings {
  const { data } = useQuery({
    queryKey: settingsKey,
    queryFn: () => window.burrowly.settings.get(),
    staleTime: Infinity,
  });
  return data ?? DEFAULT_SETTINGS;
}

/** Changes settings in main, then shows what main kept. */
export function useChangeSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsPatch) => window.burrowly.settings.set(patch),
    onSuccess: (settings) => queryClient.setQueryData(settingsKey, settings),
  });
}
