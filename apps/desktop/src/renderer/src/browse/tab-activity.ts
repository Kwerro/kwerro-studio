// SPDX-License-Identifier: GPL-3.0-or-later

import { createContext, useContext } from 'react';

/**
 * Whether the tab a view belongs to is the one showing. Open tabs stay
 * mounted when another is shown, so their results, scroll positions and
 * expanded rows are as they were left; a hidden tab uses this to stop work
 * nobody sees, such as polling the server.
 */
export const TabActive = createContext(true);

export const useTabActive = (): boolean => useContext(TabActive);
