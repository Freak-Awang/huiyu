package com.im.server.presence;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.im.common.entity.SysUser;
import com.im.server.mapper.UserMapper;
import org.springframework.stereotype.Component;

import java.util.Set;
import java.util.stream.Collectors;

/** Matches the existing enterprise directory: every active account can see active members.
 * Extend this policy with tenant/contact restrictions when directory permissions change. */
@Component
public class PresenceAudience {
    private final UserMapper users;
    public PresenceAudience(UserMapper users) { this.users = users; }

    public Set<Long> visibleUserIds(Long viewerId) {
        Set<Long> directory = activeDirectory();
        return directory.contains(viewerId) ? directory : Set.of();
    }

    public Set<Long> getPresenceSubscribers(Long targetId) {
        // Includes offline transitions of accounts just disabled/removed from the directory.
        return activeDirectory();
    }

    public boolean canViewPresence(Long viewerId, Long targetId) {
        return visibleUserIds(viewerId).contains(targetId);
    }

    private Set<Long> activeDirectory() {
        return users.selectList(new LambdaQueryWrapper<SysUser>().select(SysUser::getId)
                .eq(SysUser::getStatus, 1)).stream().map(SysUser::getId).collect(Collectors.toSet());
    }
}
