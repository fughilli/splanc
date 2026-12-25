// mesh_topic_pub's publisher (hitl_mesh_topics.py): a driver whose export is a topic, so
// the member offers it to the mesh (docs/design/mesh-messaging.md §2.2). Counts its polls.
export float count : topic "test/count";
state float t;
void poll() {
  t = t + 1.0;
  count = t;
}
