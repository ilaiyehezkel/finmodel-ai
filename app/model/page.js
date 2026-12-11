import Workspace from "./Workspace";

export const metadata = { title: "Modeling · FinModel AI" };

// The modeling workspace. ?mode=build or ?mode=learn picks the mode;
// ?history=1 opens the conversation history.
export default function ModelPage() {
  return <Workspace />;
}
