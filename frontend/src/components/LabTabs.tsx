import { NavLink } from 'react-router-dom'
import { TabStrip } from './TabStrip'

/** Links between the lab's day list and its setup pages. */
export function LabTabs() {
  return (
    <TabStrip label="Lab pages">
      <NavLink to="/lab" end>
        Lab orders
      </NavLink>
      <NavLink to="/lab/tests">Report templates</NavLink>
      <NavLink to="/lab/packages">Packages</NavLink>
      <NavLink to="/lab/settings">Preferences</NavLink>
    </TabStrip>
  )
}
