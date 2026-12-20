#import <Foundation/Foundation.h>
#import <Intents/Intents.h>
#import <Security/Security.h>
#import <UserNotifications/UserNotifications.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <initializer_list>
#include <utility>

namespace {
using Completion = void (^)(NSError *);
using AddRequest = void (*)(id, SEL, UNNotificationRequest *, Completion);
AddRequest originalAddRequest = nullptr;
NSMutableDictionary<NSString *, INSendMessageIntent *> *pending;

bool authorized() {
  SecTaskRef task = SecTaskCreateFromSelf(kCFAllocatorDefault);
  if (!task) return false;
  CFTypeRef value = SecTaskCopyValueForEntitlement(task, CFSTR("com.apple.developer.usernotifications.communication"), nullptr);
  CFRelease(task);
  bool enabled = value && CFEqual(value, kCFBooleanTrue);
  if (value) CFRelease(value);
  id activities = [NSBundle.mainBundle objectForInfoDictionaryKey:@"NSUserActivityTypes"];
  return enabled && [activities isKindOfClass:NSArray.class] && [activities containsObject:@"INSendMessageIntent"];
}

// Electron still constructs and owns the UNNotificationRequest and its click,
// dismissal and history registration. We enrich only the matching request ID,
// synchronously, after the sender-only donation has finished.
void addRequest(id center, SEL selector, UNNotificationRequest *request, Completion completion) {
  INSendMessageIntent *intent;
  @synchronized (pending) {
    intent = pending[request.identifier];
    [pending removeObjectForKey:request.identifier];
  }
  if (intent) {
    UNNotificationContent *content = request.content;
    NSError *error = nil;
    UNNotificationContent *updated = [content contentByUpdatingWithProvider:(id<UNNotificationContentProviding>)intent error:&error];
    if (updated && !error && [updated.threadIdentifier isEqualToString:content.threadIdentifier] &&
        [updated.title isEqualToString:content.title] && [updated.subtitle isEqualToString:content.subtitle] &&
        [updated.body isEqualToString:content.body] &&
        updated.attachments.count == 0) {
      request = [UNNotificationRequest requestWithIdentifier:request.identifier content:updated trigger:request.trigger];
    }
  }
  originalAddRequest(center, selector, request, completion);
}

bool install() {
  if (originalAddRequest) return true;
  if (!authorized()) return false;
  Class centerClass = [UNUserNotificationCenter.currentNotificationCenter class];
  SEL selector = @selector(addNotificationRequest:withCompletionHandler:);
  Method method = class_getInstanceMethod(centerClass, selector);
  if (!method) return false;
  pending = [NSMutableDictionary dictionary];
  originalAddRequest = reinterpret_cast<AddRequest>(method_getImplementation(method));
  if (!class_addMethod(centerClass, selector, reinterpret_cast<IMP>(addRequest), method_getTypeEncoding(method)))
    method_setImplementation(method, reinterpret_cast<IMP>(addRequest));
  return true;
}

NSString *stringArg(napi_env env, napi_value value) {
  size_t size = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size == 0 || size > 4096) return nil;
  NSMutableData *bytes = [NSMutableData dataWithLength:size + 1];
  if (napi_get_value_string_utf8(env, value, static_cast<char *>(bytes.mutableBytes), size + 1, &size) != napi_ok) return nil;
  return [[NSString alloc] initWithBytes:bytes.bytes length:size encoding:NSUTF8StringEncoding];
}

napi_value booleanResult(napi_env env, bool result) {
  napi_value value;
  napi_get_boolean(env, result, &value);
  return value;
}

napi_value available(napi_env env, napi_callback_info) {
  return booleanResult(env, install());
}

struct Preparation {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  NSString *identifier;
  INSendMessageIntent *intent;
  bool donated = false;
};

void donate(napi_env, void *data) {
  auto *preparation = static_cast<Preparation *>(data);
  @autoreleasepool {
    INSendMessageIntent *intent = preparation->intent;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block bool success = false;
    dispatch_async(dispatch_get_main_queue(), ^{
      INInteraction *interaction = [[INInteraction alloc] initWithIntent:intent response:nil];
      interaction.direction = INInteractionDirectionIncoming;
      [interaction donateInteractionWithCompletion:^(NSError *error) {
        success = error == nil;
        dispatch_semaphore_signal(done);
      }];
    });
    preparation->donated = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC)) == 0 && success;
  }
}

void completed(napi_env env, napi_status status, void *data) {
  auto *preparation = static_cast<Preparation *>(data);
  bool ready = status == napi_ok && preparation->donated;
  if (ready) {
    NSString *identifier = preparation->identifier;
    INSendMessageIntent *intent = preparation->intent;
    @synchronized (pending) {
      ready = pending.count < 128;
      if (ready) pending[identifier] = intent;
    }
    if (ready) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      @synchronized (pending) {
        if (pending[identifier] == intent) [pending removeObjectForKey:identifier];
      }
    });
  }
  napi_resolve_deferred(env, preparation->deferred, booleanResult(env, ready));
  napi_delete_async_work(env, preparation->work);
  delete preparation;
}

napi_value prepare(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value argv[5];
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc != 5 || !install()) return booleanResult(env, false);
  NSString *identifier = stringArg(env, argv[0]), *group = stringArg(env, argv[1]), *senderId = stringArg(env, argv[2]),
    *displayName = stringArg(env, argv[3]);
  void *data = nullptr;
  size_t length = 0;
  if (!identifier || !group || !senderId || !displayName ||
      napi_get_buffer_info(env, argv[4], &data, &length) != napi_ok || length == 0 || length > 1024 * 1024)
    return booleanResult(env, false);
  INImage *avatar = [INImage imageWithImageData:[NSData dataWithBytes:data length:length]];
  INPersonHandle *handle = [[INPersonHandle alloc] initWithValue:senderId type:INPersonHandleTypeUnknown];
  INPerson *sender = [[INPerson alloc] initWithPersonHandle:handle nameComponents:nil displayName:displayName image:avatar
      contactIdentifier:nil customIdentifier:senderId isMe:NO suggestionType:INPersonSuggestionTypeNone];
  INPersonHandle *ownerHandle = [[INPersonHandle alloc] initWithValue:@"wolfpack-owner" type:INPersonHandleTypeUnknown];
  INPerson *owner = [[INPerson alloc] initWithPersonHandle:ownerHandle nameComponents:nil displayName:nil image:nil
      contactIdentifier:nil customIdentifier:@"wolfpack-owner" isMe:YES suggestionType:INPersonSuggestionTypeNone];
  // The actual preview remains in Electron's notification content, never Siri's donated interaction.
  INSendMessageIntent *intent = [[INSendMessageIntent alloc] initWithRecipients:@[owner] outgoingMessageType:INOutgoingMessageTypeOutgoingMessageText
      content:nil speakableGroupName:nil conversationIdentifier:group serviceName:@"Wolfpack" sender:sender attachments:nil];
  auto *preparation = new Preparation;
  preparation->identifier = identifier;
  preparation->intent = intent;
  napi_value promise, name;
  napi_create_promise(env, &preparation->deferred, &promise);
  napi_create_string_utf8(env, "Wolfpack notification sender", NAPI_AUTO_LENGTH, &name);
  if (napi_create_async_work(env, nullptr, name, donate, completed, preparation, &preparation->work) != napi_ok ||
      napi_queue_async_work(env, preparation->work) != napi_ok) {
    napi_resolve_deferred(env, preparation->deferred, booleanResult(env, false));
    if (preparation->work) napi_delete_async_work(env, preparation->work);
    delete preparation;
  }
  return promise;
}

napi_value discard(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) == napi_ok && argc == 1) {
    NSString *identifier = stringArg(env, argv[0]);
    if (identifier) @synchronized (pending) { [pending removeObjectForKey:identifier]; }
  }
  return booleanResult(env, true);
}

napi_value init(napi_env env, napi_value exports) {
  for (const auto &method : {std::pair<const char *, napi_callback>{"available", available}, {"prepare", prepare}, {"discard", discard}}) {
    napi_value value;
    napi_create_function(env, method.first, NAPI_AUTO_LENGTH, method.second, nullptr, &value);
    napi_set_named_property(env, exports, method.first, value);
  }
  return exports;
}
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
