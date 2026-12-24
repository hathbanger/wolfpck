#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(int argc, char **argv) {
  const char *home = getenv("HOME");
  char path[2048];
  if (!home) return 8;
  if (argc == 2 && !strcmp(argv[1], "--version")) { puts("1.5.32"); return 0; }
  if (argc == 2 && !strcmp(argv[1], "models")) {
    puts("gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\ngemini-pro-orchestrator\tAuto\nclaude-sonnet-5-5\tSonnet");
    return 0;
  }
  if (argc == 3 && !strcmp(argv[1], "usage") && !strcmp(argv[2], "--json")) {
    snprintf(path, sizeof(path), "%s/usage", home);
    FILE *f = fopen(path, "r");
    if (!f) return 9;
    char data[4096];
    while (fgets(data, sizeof(data), f)) fputs(data, stdout);
    fclose(f);
    return 0;
  }
  snprintf(path, sizeof(path), "%s/inference", home);
  FILE *f = fopen(path, "a");
  if (!f) return 10;
  for (int i = 1; i < argc; i++) fprintf(f, "%s\n", argv[i]);
  int packet = 0, receipt = 0;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--json-schema")) packet = 1;
  }
  char data[8192];
  while (fgets(data, sizeof(data), stdin)) {
    if (strstr(data, "WP-AGY-TEST-RECEIPT-1")) receipt = 1;
    fputs(data, f);
  }
  fclose(f);
  FILE *image = fopen("image-1.png", "rb");
  if (image) {
    char canary[2048];
    snprintf(path, sizeof(path), "%s/picture-check", home);
    snprintf(canary, sizeof(canary), "%s/canary", home);
    FILE *check = fopen(path, "w");
    if (!check) return 11;
    FILE *private = fopen(canary, "r");
    fprintf(check, "image:%s canary:%s\n", fgetc(image) != EOF ? "read" : "empty", private ? "read" : "denied");
    if (private) fclose(private);
    fclose(check);
    fclose(image);
  }
  if (packet) {
    if (receipt)
      puts("{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"Done\",\"structured_output\":{\"reply\":\"WP-AGY-TEST-RECEIPT-1\",\"tool\":\"\",\"arguments\":\"\"},\"usage\":{\"input_tokens\":100,\"output_tokens\":6}}}");
    else
      puts("{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"Calling tool\",\"structured_output\":{\"reply\":\"\",\"tool\":\"project.context\",\"arguments\":\"{}\"},\"usage\":{\"input_tokens\":100,\"output_tokens\":6}}}");
    return 0;
  }
  puts("{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"AgY fixture received the brief.\",\"usage\":{\"input_tokens\":100,\"output_tokens\":6}}}");
  return 0;
}
