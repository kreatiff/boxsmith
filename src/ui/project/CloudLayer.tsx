import { CLOUD_ENABLED } from '../../cloud/http';
import { ConflictDialog } from './ConflictDialog';
import { ProjectGate } from './ProjectGate';
import { SaveToAccountPrompt } from './SaveToAccountPrompt';

/** The cloud project dialogs and the loading cover; nothing while cloud saving is off. */
export function CloudLayer() {
  if (!CLOUD_ENABLED) return null;
  return (
    <>
      <ProjectGate />
      <ConflictDialog />
      <SaveToAccountPrompt />
    </>
  );
}
