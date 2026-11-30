import { NavLink } from 'react-router-dom'
import { TabStrip } from './TabStrip'

/** The doctor's pages on one line under the top bar. The patient list is one of them. */
export function DoctorTabs() {
  return (
    <TabStrip label="Doctor pages">
      <NavLink to="/doctor" end>
        Queue
      </NavLink>
      <NavLink to="/doctor/consults">Consults</NavLink>
      <NavLink to="/doctor/results">Results</NavLink>
      <NavLink to="/patients">Patients</NavLink>
      <NavLink to="/doctor/library">My library</NavLink>
      <NavLink to="/reps">Medical reps</NavLink>
    </TabStrip>
  )
}
